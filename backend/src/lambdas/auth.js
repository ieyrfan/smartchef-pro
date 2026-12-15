"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = void 0;
const crypto = require("crypto");
const client_dynamodb_1 = require("@aws-sdk/client-dynamodb");
const lib_dynamodb_1 = require("@aws-sdk/lib-dynamodb");

const JWT_SECRET = process.env.JWT_SECRET;
const USERS_TABLE = process.env.USERS_TABLE || 'Users';
const TOKEN_TTL_SECONDS = 60 * 60 * 8;
const CORS = { 'Access-Control-Allow-Origin': '*' };

const b64url = (input) => Buffer.from(input).toString('base64url');

const signJwt = (payload) => {
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const now = Math.floor(Date.now() / 1000);
    const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + TOKEN_TTL_SECONDS }));
    const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
    return `${header}.${body}.${signature}`;
};

const hashPassword = (password) => {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
};

const verifyPassword = (password, stored) => {
    const [salt, hash] = String(stored || '').split(':');
    if (!salt || !hash) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
};

const respond = (statusCode, body) => ({ statusCode, headers: CORS, body: JSON.stringify(body) });

const client = new client_dynamodb_1.DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });
const docClient = lib_dynamodb_1.DynamoDBDocumentClient.from(client);

const handler = async (event) => {
    if (!JWT_SECRET) {
        return respond(500, { message: 'Server misconfigured' });
    }
    try {
        const body = JSON.parse(event.body || '{}');
        const { action, password } = body;
        const email = String(body.email || '').trim().toLowerCase();
        if (!email || !password) {
            return respond(400, { message: 'Email and password required' });
        }
        if (action === 'register') {
            if (String(password).length < 8) {
                return respond(400, { message: 'Password must be at least 8 characters' });
            }
            // Roles and tiers are never derived from user input. Promote accounts in the Users table.
            const item = { email, password_hash: hashPassword(password), role: 'USER', tier: 'FREE' };
            try {
                await docClient.send(new lib_dynamodb_1.PutCommand({
                    TableName: USERS_TABLE,
                    Item: item,
                    ConditionExpression: 'attribute_not_exists(email)'
                }));
            }
            catch (err) {
                if (err.name === 'ConditionalCheckFailedException') {
                    return respond(409, { message: 'Email already registered' });
                }
                throw err;
            }
            const token = signJwt({ email, role: item.role, tier: item.tier });
            return respond(200, { message: 'Registered successfully', token, user: { email, role: item.role, tier: item.tier } });
        }
        if (action === 'login') {
            const result = await docClient.send(new lib_dynamodb_1.GetCommand({ TableName: USERS_TABLE, Key: { email } }));
            if (!result.Item || !verifyPassword(password, result.Item.password_hash)) {
                return respond(401, { message: 'Invalid email or password' });
            }
            const { role, tier } = result.Item;
            const token = signJwt({ email, role, tier });
            return respond(200, { message: 'Login successful', token, user: { email, role, tier } });
        }
        return respond(400, { message: 'Invalid action' });
    }
    catch (error) {
        console.error(error);
        return respond(500, { message: 'Internal server error' });
    }
};
exports.handler = handler;

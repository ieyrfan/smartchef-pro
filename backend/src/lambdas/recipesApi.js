"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = void 0;
const crypto = require("crypto");
const client_dynamodb_1 = require("@aws-sdk/client-dynamodb");
const lib_dynamodb_1 = require("@aws-sdk/lib-dynamodb");
const uuid_1 = require("uuid");

const client = new client_dynamodb_1.DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });
const docClient = lib_dynamodb_1.DynamoDBDocumentClient.from(client);
const TABLE_NAME = process.env.RECIPES_TABLE || 'Recipes';
const JWT_SECRET = process.env.JWT_SECRET;
const CORS = { 'Access-Control-Allow-Origin': '*' };
const ALLOWED_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
const ALLOWED_RECIPE_FIELDS = ['title', 'description', 'image', 'servings', 'prepTime', 'ingredients', 'steps', 'category'];

const respond = (statusCode, body) => ({ statusCode, headers: CORS, body: JSON.stringify(body) });

// Returns the verified token payload, or null when the token is missing, tampered with or expired.
const verifyJwt = (event) => {
    const auth = event.headers?.Authorization || event.headers?.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const parts = token.split('.');
    if (!JWT_SECRET || parts.length !== 3) return null;
    const [header, body, signature] = parts;
    const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
        return payload;
    }
    catch {
        return null;
    }
};

const handler = async (event) => {
    const method = event.httpMethod;
    try {
        const user = verifyJwt(event);
        const isAdmin = user?.role === 'ADMIN';
        if (method === 'GET') {
            const q = event.queryStringParameters?.q?.toLowerCase() || '';
            const scanResult = await docClient.send(new lib_dynamodb_1.ScanCommand({ TableName: TABLE_NAME }));
            let recipes = scanResult.Items || [];
            if (!isAdmin) {
                recipes = recipes.filter(r => r.status === 'APPROVED');
            }
            if (q) {
                recipes = recipes.filter(r => r.title?.toLowerCase().includes(q) || r.ingredients?.some((i) => i.name?.toLowerCase().includes(q)));
            }
            return respond(200, recipes);
        }
        if (method === 'POST') {
            if (!user) return respond(401, { message: 'Sign in to submit a recipe' });
            const body = JSON.parse(event.body || '{}');
            const fields = Object.fromEntries(Object.entries(body).filter(([k]) => ALLOWED_RECIPE_FIELDS.includes(k)));
            const item = {
                ...fields,
                recipe_id: (0, uuid_1.v4)(),
                author_email: user.email,
                status: 'PENDING',
                created_at: new Date().toISOString()
            };
            await docClient.send(new lib_dynamodb_1.PutCommand({ TableName: TABLE_NAME, Item: item }));
            return respond(201, item);
        }
        if (method === 'PUT') {
            if (!isAdmin) return respond(403, { message: 'Admin access required' });
            const { recipe_id, status } = JSON.parse(event.body || '{}');
            if (!recipe_id || !ALLOWED_STATUSES.includes(status)) {
                return respond(400, { message: 'Missing recipe_id or invalid status' });
            }
            const result = await docClient.send(new lib_dynamodb_1.UpdateCommand({
                TableName: TABLE_NAME,
                Key: { recipe_id },
                UpdateExpression: 'set #s = :status',
                ConditionExpression: 'attribute_exists(recipe_id)',
                ExpressionAttributeNames: { '#s': 'status' },
                ExpressionAttributeValues: { ':status': status },
                ReturnValues: 'ALL_NEW'
            }));
            return respond(200, result.Attributes);
        }
        return respond(405, { message: 'Method Not Allowed' });
    }
    catch (error) {
        console.error(error);
        return respond(500, { message: 'Internal Server Error' });
    }
};
exports.handler = handler;

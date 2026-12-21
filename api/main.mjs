// TATU API on Vercel: every /api/* request goes to the same handler the local server uses.
import { handleApi } from './_shared.mjs';

export const GET = handleApi, POST = handleApi, PUT = handleApi, PATCH = handleApi, DELETE = handleApi, OPTIONS = handleApi, HEAD = handleApi;

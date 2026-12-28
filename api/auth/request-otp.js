import { handleAuthAction } from '../../server/handlers/auth.js';

export default async function handler(req, res) {
  return handleAuthAction('request-otp', req, res);
}

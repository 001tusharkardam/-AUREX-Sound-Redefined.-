import { handleYtAction } from '../../server/handlers/yt.js';

export default async function handler(req, res) {
  return handleYtAction('resolve', req, res);
}

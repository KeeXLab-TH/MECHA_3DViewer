import { handleAdminUsers, type NodeReq, type NodeRes } from '../../server/authHandlers';

export default function handler(req: NodeReq, res: NodeRes) {
  return handleAdminUsers(req, res);
}

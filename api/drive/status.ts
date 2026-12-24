import { handleDriveStatus, type NodeReq, type NodeRes } from '../../server/googleDrive.js';

export default function handler(req: NodeReq, res: NodeRes) {
  return handleDriveStatus(req, res);
}

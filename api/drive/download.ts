import { handleDriveDownload, type NodeReq, type NodeRes } from '../../server/googleDrive.js';

export default function handler(req: NodeReq, res: NodeRes) {
  return handleDriveDownload(req, res);
}

import { handleDriveUpload, type NodeReq, type NodeRes } from '../../server/googleDrive';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default function handler(req: NodeReq, res: NodeRes) {
  return handleDriveUpload(req, res);
}

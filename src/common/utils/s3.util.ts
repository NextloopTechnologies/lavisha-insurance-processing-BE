// the client below reads process.env when this file is first imported, which
// is before ConfigModule.forRoot() (in AppModule) has loaded .env
import 'dotenv/config';
import { S3Client } from '@aws-sdk/client-s3';

export const s3 = new S3Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY,
    secretAccessKey: process.env.AWS_SECRET_KEY,
  },
});
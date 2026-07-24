import { DefaultAzureCredential } from '@azure/identity';
import {
  BlobSASPermissions,
  BlobServiceClient,
  BlobDownloadResponseParsed,
  ContainerClient,
  generateBlobSASQueryParameters,
} from '@azure/storage-blob';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from './errors';
import { BlobContainer, BlobReference, BlobStore, ReadinessCheckResult } from './types';

// Shared with app.ts's agent download-url endpoint so the JSON `expiresAt` it reports to
// callers (e.g. the M365 Copilot Studio Agent) stays in sync with the real SAS lifetime here.
export const USER_DELEGATION_SAS_TTL_MS = 15 * 60_000;

async function streamToBuffer(response: BlobDownloadResponseParsed): Promise<Buffer> {
  const stream = response.readableStreamBody;
  if (!stream) {
    return Buffer.alloc(0);
  }

  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

export class LocalDiskBlobStore implements BlobStore {
  readonly mode = 'local' as const;

  constructor(private readonly baseDir: string) {}

  private resolvePath(reference: Pick<BlobReference, 'container' | 'blobName'>): string {
    return path.join(this.baseDir, reference.container, reference.blobName);
  }

  async writeBuffer(
    container: BlobContainer,
    blobName: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<BlobReference> {
    const targetPath = this.resolvePath({ container, blobName });
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, buffer);
    return { container, blobName, contentType, sizeBytes: buffer.length };
  }

  async readBuffer(reference: BlobReference): Promise<Buffer> {
    return fs.readFile(this.resolvePath(reference));
  }

  async getDownloadUrl(): Promise<string | null> {
    return null;
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    await fs.mkdir(this.baseDir, { recursive: true });
    return { ok: true, mode: this.mode, details: `本地目录：${this.baseDir}` };
  }
}

export class RealAzureBlobStore implements BlobStore {
  readonly mode = 'azure' as const;
  private readonly serviceClient: BlobServiceClient;
  private readonly credential = new DefaultAzureCredential();

  constructor(private readonly storageAccountUrl: string) {
    this.serviceClient = new BlobServiceClient(storageAccountUrl, this.credential);
  }

  private getContainerClient(container: BlobContainer): ContainerClient {
    return this.serviceClient.getContainerClient(container);
  }

  async writeBuffer(
    container: BlobContainer,
    blobName: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<BlobReference> {
    const containerClient = this.getContainerClient(container);
    await containerClient.createIfNotExists();
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    await blockBlobClient.uploadData(buffer, {
      blobHTTPHeaders: { blobContentType: contentType },
    });

    return { container, blobName, contentType, sizeBytes: buffer.length };
  }

  async readBuffer(reference: BlobReference): Promise<Buffer> {
    const response = await this.getContainerClient(reference.container)
      .getBlobClient(reference.blobName)
      .download();

    return streamToBuffer(response);
  }

  async getDownloadUrl(reference: BlobReference, downloadFileName: string): Promise<string> {
    const startsOn = new Date(Date.now() - 60_000);
    const expiresOn = new Date(Date.now() + USER_DELEGATION_SAS_TTL_MS);
    const delegationKey = await this.serviceClient.getUserDelegationKey(startsOn, expiresOn);
    const sas = generateBlobSASQueryParameters(
      {
        containerName: reference.container,
        blobName: reference.blobName,
        permissions: BlobSASPermissions.parse('r'),
        startsOn,
        expiresOn,
        contentDisposition: `attachment; filename="${downloadFileName}"`,
        contentType: reference.contentType,
      },
      delegationKey,
      this.serviceClient.accountName,
    ).toString();

    return `${this.storageAccountUrl}/${reference.container}/${reference.blobName}?${sas}`;
  }

  async checkReadiness(): Promise<ReadinessCheckResult> {
    try {
      // Use a container-level call (covered by "Storage Blob Data Contributor"'s
      // containers/read action) rather than the account-level service properties
      // call, which requires blobServices/read — an action that role does not grant.
      await this.getContainerClient('documents').getProperties();
      return { ok: true, mode: this.mode, details: 'Azure Blob Storage 可访问。' };
    } catch (error) {
      return {
        ok: false,
        mode: this.mode,
        details: error instanceof Error ? error.message : 'Azure Blob Storage 不可访问。',
      };
    }
  }
}

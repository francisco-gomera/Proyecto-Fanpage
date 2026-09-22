import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma.module';
import { MetaGraphClient } from '../meta/meta-graph.client';
import { TokenVaultService } from '../crypto/token-vault.service';
@Injectable()
export class FacebookPagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly meta: MetaGraphClient,
    private readonly vault: TokenVaultService,
  ) {}
  list(workspaceId: string) {
    return this.prisma.facebookPage.findMany({
      where: { workspaceId },
      select: {
        id: true,
        facebookPageId: true,
        name: true,
        pictureUrl: true,
        status: true,
        grantedTasks: true,
        lastSyncedAt: true,
      },
      orderBy: { name: 'asc' },
    });
  }
  async get(workspaceId: string, id: string) {
    const page = await this.prisma.facebookPage.findFirst({
      where: { id, workspaceId },
      select: {
        id: true,
        facebookPageId: true,
        name: true,
        pictureUrl: true,
        status: true,
        grantedTasks: true,
        lastSyncedAt: true,
      },
    });
    if (!page) throw new NotFoundException();
    return page;
  }
  async sync(userId: string, workspaceId: string) {
    const connection = await this.prisma.metaConnection.findFirst({
      where: { userId, status: 'ACTIVE' },
    });
    if (!connection) throw new NotFoundException('No active Meta connection');
    const token = this.vault.decrypt({
      ciphertext: connection.userTokenCiphertext,
      iv: connection.userTokenIv,
      authTag: connection.userTokenAuthTag,
      keyVersion: connection.encryptionKeyVersion,
    });
    const remote = await this.meta.listManagedPages(token);
    const ids = remote.data.map((p) => p.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.facebookPage.updateMany({
        where: { workspaceId, metaConnectionId: connection.id, facebookPageId: { notIn: ids } },
        data: { status: 'DISCONNECTED' },
      });
      for (const page of remote.data) {
        const encrypted = this.vault.encrypt(page.access_token);
        await tx.facebookPage.upsert({
          where: { workspaceId_facebookPageId: { workspaceId, facebookPageId: page.id } },
          create: {
            workspaceId,
            metaConnectionId: connection.id,
            facebookPageId: page.id,
            name: page.name,
            pictureUrl: page.picture?.data?.url,
            grantedTasks: page.tasks ?? [],
            pageTokenCiphertext: encrypted.ciphertext,
            pageTokenIv: encrypted.iv,
            pageTokenAuthTag: encrypted.authTag,
            encryptionKeyVersion: encrypted.keyVersion,
            lastSyncedAt: new Date(),
          },
          update: {
            metaConnectionId: connection.id,
            name: page.name,
            pictureUrl: page.picture?.data?.url,
            grantedTasks: page.tasks ?? [],
            status: 'ACTIVE',
            pageTokenCiphertext: encrypted.ciphertext,
            pageTokenIv: encrypted.iv,
            pageTokenAuthTag: encrypted.authTag,
            encryptionKeyVersion: encrypted.keyVersion,
            lastSyncedAt: new Date(),
          },
        });
      }
    });
    return this.list(workspaceId);
  }
}

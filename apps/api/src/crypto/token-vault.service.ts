import { Injectable } from '@nestjs/common';
import type { PrismaClient } from '@fanpage/database';
import { TokenVault } from '@fanpage/security';

@Injectable()
export class TokenVaultService extends TokenVault {
  async rotateStoredTokens(prisma: PrismaClient): Promise<{
    rotatedConnections: number;
    rotatedPages: number;
  }> {
    const activeVersion = this.getActiveVersion();

    const staleConnections = await prisma.metaConnection.findMany({
      where: { encryptionKeyVersion: { lt: activeVersion } },
    });

    let rotatedConnections = 0;
    for (const conn of staleConnections) {
      const rotated = this.rotate({
        ciphertext: conn.userTokenCiphertext,
        iv: conn.userTokenIv,
        authTag: conn.userTokenAuthTag,
        keyVersion: conn.encryptionKeyVersion,
      });

      await prisma.metaConnection.update({
        where: { id: conn.id },
        data: {
          userTokenCiphertext: rotated.ciphertext,
          userTokenIv: rotated.iv,
          userTokenAuthTag: rotated.authTag,
          encryptionKeyVersion: rotated.keyVersion,
        },
      });
      rotatedConnections++;
    }

    const stalePages = await prisma.facebookPage.findMany({
      where: { encryptionKeyVersion: { lt: activeVersion } },
    });

    let rotatedPages = 0;
    for (const page of stalePages) {
      const rotated = this.rotate({
        ciphertext: page.pageTokenCiphertext,
        iv: page.pageTokenIv,
        authTag: page.pageTokenAuthTag,
        keyVersion: page.encryptionKeyVersion,
      });

      await prisma.facebookPage.update({
        where: { id: page.id },
        data: {
          pageTokenCiphertext: rotated.ciphertext,
          pageTokenIv: rotated.iv,
          pageTokenAuthTag: rotated.authTag,
          encryptionKeyVersion: rotated.keyVersion,
        },
      });
      rotatedPages++;
    }

    return { rotatedConnections, rotatedPages };
  }
}

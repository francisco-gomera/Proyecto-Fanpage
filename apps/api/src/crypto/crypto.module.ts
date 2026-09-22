import { Global, Module } from '@nestjs/common';
import { TokenVaultService } from './token-vault.service';
@Global() @Module({ providers: [TokenVaultService], exports: [TokenVaultService] }) export class CryptoModule {}

import { Injectable } from '@nestjs/common';
import { TokenVault } from '@fanpage/security';
@Injectable()
export class TokenVaultService extends TokenVault {}

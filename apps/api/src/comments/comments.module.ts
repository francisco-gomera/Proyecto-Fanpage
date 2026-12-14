import { Module } from '@nestjs/common';
import { CryptoModule } from '../crypto/crypto.module';
import { MetaModule } from '../meta/meta.module';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';

@Module({
  imports: [CryptoModule, MetaModule],
  controllers: [CommentsController],
  providers: [CommentsService],
})
export class CommentsModule {}

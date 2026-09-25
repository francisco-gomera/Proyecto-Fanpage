import { Controller, Get, Inject } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { HealthService } from './health.service';

@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Get()
  async root() {
    return this.health.checkReadiness();
  }

  @Get('ready')
  async ready() {
    return this.health.checkReadiness();
  }

  @Get('readiness')
  async readiness() {
    return this.health.checkReadiness();
  }

  @Get('live')
  live() {
    return this.health.checkLiveness();
  }

  @Get('liveness')
  liveness() {
    return this.health.checkLiveness();
  }
}

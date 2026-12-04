// Start Sampling Flow → PLM Templates picker over REAL HTTP: the real PlmModule (SampleFlowController) on the
// throwaway test database behind the app's REAL authentication — JwtStrategy + global JwtAuthGuard (passport-jwt,
// Bearer token, issuer, expiry), the global RolesGuard and LegacyCompanyGuard, the validation pipe, exception
// filter and response envelope, mounted under /api/v1 like main.ts. Tokens are signed exactly as AuthService's
// sign-in signs them (same payload, secret config and issuer) with a per-run random test secret.
// Run: npm run test:sample-flow
import { useTestDatabase, assertSafeTestDatabase, DEV_DATABASE_NAME } from '../packing-list/test-db';
useTestDatabase();
import { randomBytes } from 'crypto';
process.env.NEXUSCORE_JWT_SECRET = randomBytes(48).toString('base64url');
process.env.NEXUSCORE_JWT_REFRESH_SECRET = randomBytes(48).toString('base64url');

import 'reflect-metadata';
import { after, before, describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { AddressInfo } from 'net';
import { Global, INestApplication, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import jwtConfig from '../../src/config/jwt.config';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MessagingService } from '../../src/messaging/messaging.service';
import { JwtStrategy } from '../../src/modules/auth/strategies/jwt.strategy';
import { JwtAuthGuard } from '../../src/common/guards/jwt-auth.guard';
import { RolesGuard } from '../../src/common/guards/roles.guard';
import { LegacyCompanyGuard } from '../../src/modules/legacy-erp/legacy-company-scope';
import { nexuscoreValidationPipe } from '../../src/common/pipes/validation.pipe';
import { GlobalExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { ResponseInterceptor } from '../../src/common/interceptors/response.interceptor';
import { PlmModule } from '../../src/modules/plm/plm.module';

let app: INestApplication;
let base: string;
let prisma: PrismaService;
let jwt: JwtService;
let config: ConfigService;
const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
let seq = 0;
const uniq = (p: string) => `${p}${RUN}${++seq}`.slice(0, 40);
type U = { id: string; email: string; companyId: string; branchId: string };
let A: U; let B: U;
let cardA: string; let tplA: string; let tplCode: string;

@Global()
@Module({ providers: [{ provide: MessagingService, useValue: { publish: async () => {} } }], exports: [MessagingService] })
class StubMessagingModule {}

/** A token as AuthService.generateTokens signs it (payload, secret, expiry; issuer from JwtModule). */
const tokenFor = (u: U, opts: { secret?: string; expiresIn?: string | number } = {}) =>
  jwt.signAsync({ sub: u.id, email: u.email, companyId: u.companyId, branchId: u.branchId },
    { secret: opts.secret ?? config.get<string>('jwt.secret'), expiresIn: (opts.expiresIn ?? config.get<string>('jwt.expiresIn', '7d')) as any, issuer: config.get<string>('jwt.issuer', 'nexuscore') });
const get = (path: string, token?: string | null) =>
  fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) as any }));

before(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [jwtConfig] }),
      PassportModule,
      JwtModule.registerAsync({ inject: [ConfigService], useFactory: (c: ConfigService) => ({ secret: c.get('jwt.secret'), signOptions: { issuer: c.get('jwt.issuer', 'nexuscore') } }) }),
      PrismaModule, StubMessagingModule, PlmModule,
    ],
    providers: [
      JwtStrategy,
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(nexuscoreValidationPipe);
  prisma = app.get(PrismaService);
  app.useGlobalGuards(new RolesGuard(app.get(Reflector), prisma), new LegacyCompanyGuard(prisma));
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/plm`;
  jwt = app.get(JwtService);
  config = app.get(ConfigService);

  const [{ db }] = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  assertSafeTestDatabase(db);
  assert.notEqual(db, DEV_DATABASE_NAME);
  const mk = async (): Promise<U> => {
    const companyId = (await prisma.company.create({ data: { name: uniq('Co') } })).id;
    const branchId = (await prisma.branch.create({ data: { companyId, name: uniq('HQ') } })).id;
    const email = `${uniq('u')}@test.invalid`.toLowerCase();
    return { id: (await prisma.user.create({ data: { companyId, branchId, name: uniq('u'), email, password: 'x', mustChangePassword: false } })).id, email, companyId, branchId };
  };
  A = await mk(); B = await mk();
  const dept = (await prisma.departmentCard.create({ data: { code: uniq('D'), name: 'Development', branchId: A.branchId } })).id;
  const st = (await prisma.styleSampleType.create({ data: { code: uniq('ST'), name: 'Proto', sequence: 1 } })).id;
  tplCode = uniq('FLOW');
  const t = await prisma.plmTemplate.create({ data: { code: tplCode, name: 'Knit and dye sample', type: 'style-card', structure: {}, departmentId: dept, isActive: true, branchId: A.branchId, createdBy: A.id } });
  await prisma.plmTemplateLine.create({ data: { templateId: t.id, sequence: 0, sampleTypeId: st, duration: 2, explanation: 'Knit' } });
  tplA = t.id;
  cardA = (await prisma.sampleCard.create({ data: { sampleNumber: uniq('SC'), sampleTypeId: st, title: 'Card', departmentId: dept, branchId: A.branchId, createdBy: A.id } })).id;
});
after(async () => { await app?.close(); });

describe('PLM Templates picker — authentication over HTTP', () => {
  test('a signed-in user (Bearer token from sign-in) loads the eligible templates; search by Flow Code and by Explanation; the template opens with its Sample Types', async () => {
    const token = await tokenFor(A);
    const all = await get(`/sample-cards/${cardA}/flow-templates`, token);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(all.body.data.templates.map((t: any) => t.id), [tplA]);
    for (const q of [tplCode.slice(0, 8), 'knit and DYE']) {
      const r = await get(`/sample-cards/${cardA}/flow-templates?search=${encodeURIComponent(q)}`, token);
      assert.deepEqual(r.body.data.templates.map((t: any) => t.id), [tplA], `search "${q}"`);
    }
    assert.deepEqual((await get(`/sample-cards/${cardA}/flow-templates?search=zzz-none`, token)).body.data.templates, []);
    const detail = await get(`/sample-cards/${cardA}/flow-templates/${tplA}`, token);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.data.sampleTypes.map((s: any) => s.name), ['Proto']);
  });

  test('no token, an expired token, a token signed with another secret, or a garbage token → 401 "Authentication required" (nothing is returned)', async () => {
    const cases: [string, string | null][] = [
      ['none', null],
      ['expired', await tokenFor(A, { expiresIn: -60 })],
      ['other secret', await tokenFor(A, { secret: randomBytes(48).toString('base64url') })],
      ['garbage', 'not-a-jwt'],
    ];
    for (const [label, token] of cases) {
      const r = await get(`/sample-cards/${cardA}/flow-templates`, token);
      assert.equal(r.status, 401, label);
      assert.match(JSON.stringify(r.body), /Authentication required/, label);
      assert.ok(!JSON.stringify(r.body).includes(tplA), `${label}: no template leaked`);
    }
  });

  test('another company\'s signed-in user can\'t see this company\'s card or templates; reading writes nothing', async () => {
    const before = await prisma.sampleFlow.count();
    const tokenB = await tokenFor(B);
    const list = await get(`/sample-cards/${cardA}/flow-templates`, tokenB);
    assert.equal(list.status, 404);
    assert.ok(!JSON.stringify(list.body).includes(tplA));
    assert.equal((await get(`/sample-cards/${cardA}/flow-templates/${tplA}`, tokenB)).status, 404);
    assert.equal(await prisma.sampleFlow.count(), before);
  });
});

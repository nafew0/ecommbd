import {MigrationInterface, QueryRunner} from "typeorm";

export class StaffAuth1795557830468 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_staff_two_factor" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "userId" integer NOT NULL, "secret" text NOT NULL, "enabledAt" TIMESTAMP(6), "lastStep" integer NOT NULL DEFAULT '0', "id" SERIAL NOT NULL, CONSTRAINT "PK_3d49faed5964eab0b395a598466" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_71d08b7f8a3ef69e060c74d679" ON "bd_staff_two_factor" ("userId") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_staff_recovery_code" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "userId" integer NOT NULL, "codeHash" character varying(64) NOT NULL, "usedAt" TIMESTAMP(6), "id" SERIAL NOT NULL, CONSTRAINT "PK_c95249f2fcf86b44001ea41d864" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_ad4e38c9197c7775172eb6d477" ON "bd_staff_recovery_code" ("userId") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_staff_device" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "userId" integer NOT NULL, "deviceHash" character varying(64) NOT NULL, "userAgent" character varying(300) NOT NULL DEFAULT '', "lastSeenAt" TIMESTAMP(6) NOT NULL, "trustedUntil" TIMESTAMP(6), "id" SERIAL NOT NULL, CONSTRAINT "PK_1292be905ef6b14746ff4aba491" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a0fdc1b3bd2ca2afef91fcc703" ON "bd_staff_device" ("userId", "deviceHash") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_staff_session" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "sessionId" integer NOT NULL, "userId" integer NOT NULL, "ip" character varying(45) NOT NULL DEFAULT '', "userAgent" character varying(300) NOT NULL DEFAULT '', "startedAt" TIMESTAMP(6) NOT NULL, "lastActiveAt" TIMESTAMP(6) NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_e263458d55afbafa7965e910a65" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_cfc8ab8171cc9fadc191717537" ON "bd_staff_session" ("sessionId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_06b140147beb9815cf0dc0ba30" ON "bd_staff_session" ("userId") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_06b140147beb9815cf0dc0ba30"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_cfc8ab8171cc9fadc191717537"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_staff_session"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_a0fdc1b3bd2ca2afef91fcc703"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_staff_device"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_ad4e38c9197c7775172eb6d477"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_staff_recovery_code"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_71d08b7f8a3ef69e060c74d679"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_staff_two_factor"`, undefined);
   }

}

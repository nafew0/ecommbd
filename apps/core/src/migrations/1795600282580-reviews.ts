import {MigrationInterface, QueryRunner} from "typeorm";

export class Reviews1795600282580 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_review" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "productId" integer NOT NULL, "orderId" integer, "rating" smallint NOT NULL, "text" text NOT NULL, "name" character varying(60) NOT NULL, "phone" character varying(20), "status" character varying(12) NOT NULL, "holdReasons" jsonb NOT NULL DEFAULT '[]', "verified" boolean NOT NULL DEFAULT false, "source" character varying(12) NOT NULL, "sourceKey" character varying(100), "assetIds" jsonb NOT NULL DEFAULT '[]', "reviewedAt" TIMESTAMP NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_2031e40d639a2df0642343601a7" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_fab4ef0836fafb0d11f9e1d488" ON "bd_review" ("status") `, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_023e2c87e064bd8b21f91d0335" ON "bd_review" ("sourceKey") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_dd8203aead2eb2a57c432913b1" ON "bd_review" ("productId", "status", "reviewedAt") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_review_request" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "orderId" integer NOT NULL, "tokenHash" character varying(64) NOT NULL, "expiresAt" TIMESTAMP NOT NULL, "usedAt" TIMESTAMP, "id" SERIAL NOT NULL, CONSTRAINT "PK_1d40f31607330e5041dbb4ebf39" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_90e86f7252aadb2ddb66cecf35" ON "bd_review_request" ("orderId") `, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_0708d7fe823ffbdcc9842ffe85" ON "bd_review_request" ("tokenHash") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_0708d7fe823ffbdcc9842ffe85"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_90e86f7252aadb2ddb66cecf35"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_review_request"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_dd8203aead2eb2a57c432913b1"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_023e2c87e064bd8b21f91d0335"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_fab4ef0836fafb0d11f9e1d488"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_review"`, undefined);
   }

}

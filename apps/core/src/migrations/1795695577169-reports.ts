import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * Phase 30, reports and analytics: the summary tables (`bd_report_order`, one row per order;
 * `bd_report_line`, its lines; `bd_report_vitals`, the daily speed roll-up), the order's landing
 * page (`customFieldsLandingpage`), and indexes on `bd_sms_message.sentAt` and
 * `bd_incomplete_checkout.createdAt` for the usage and customers reports. Add-only: the generator
 * also dropped Vendure's `customFields__fix_relational_custom_fields__` columns on `asset` and
 * `asset_translation` (as in the media-library migration); those lines were removed, and the
 * columns stay, unused and nullable, so this release stays backward-compatible.
 */
export class Reports1795695577169 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_report_order" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "orderId" integer, "legacyOrderId" integer, "version" integer NOT NULL, "refreshedAt" TIMESTAMP(6) NOT NULL, "sourceUpdatedAt" TIMESTAMP(6) NOT NULL, "placedAt" TIMESTAMP(6) NOT NULL, "placedDay" date NOT NULL, "state" character varying(64) NOT NULL, "value" integer NOT NULL, "keptValue" integer NOT NULL DEFAULT '0', "items" integer NOT NULL DEFAULT '0', "payment" character varying(8) NOT NULL, "source" character varying(20) NOT NULL, "customerId" integer, "districtId" character varying(16), "courier" character varying(60), "confirmedAt" TIMESTAMP(6), "confirmedBy" integer, "cancelledAt" TIMESTAMP(6), "cancelReason" character varying(24), "deliveredAt" TIMESTAMP(6), "returnedAt" TIMESTAMP(6), "finishedDay" date, "outcome" character varying(12), "utmSource" character varying(150), "utmMedium" character varying(150), "utmCampaign" character varying(150), "salesPageId" character varying(40), "landingPage" character varying(200), "id" SERIAL NOT NULL, CONSTRAINT "PK_7dee790a210b3fc0879602de17d" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_1bee5ed0dfe5a342d9296de321" ON "bd_report_order" ("orderId") `, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fe2b1ab8daa98877acae2ff62b" ON "bd_report_order" ("legacyOrderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_ff3221a98652540532f013cfb5" ON "bd_report_order" ("placedDay") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_abaa6c787fa1a1d1164d779931" ON "bd_report_order" ("finishedDay") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_505f491870aae9c840598431e1" ON "bd_report_order" ("customerId", "placedAt") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_report_line" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "orderId" integer NOT NULL, "placedDay" date NOT NULL, "productId" integer NOT NULL, "productVariantId" integer NOT NULL, "quantity" integer NOT NULL, "value" integer NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_fdb8ed0dc6efa9a75ecc161c3fb" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_82989f6294b5c76f0cf6cc3329" ON "bd_report_line" ("orderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_f2e3c9ef72123b35fd03dd52bc" ON "bd_report_line" ("placedDay") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_report_vitals" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "day" date NOT NULL, "route" character varying(16) NOT NULL, "name" character varying(3) NOT NULL, "samples" integer NOT NULL, "p75" double precision NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_d140ff234c3aae2dd17b09d089c" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_944b2b2c7f80e88fcb7151f949" ON "bd_report_vitals" ("day", "route", "name") `, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsLandingpage" character varying(200)`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_9bb105cb874d892fb41e584fbf" ON "bd_sms_message" ("sentAt") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_dc8b09311104eadc67363d2470" ON "bd_incomplete_checkout" ("createdAt") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_dc8b09311104eadc67363d2470"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_9bb105cb874d892fb41e584fbf"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsLandingpage"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_944b2b2c7f80e88fcb7151f949"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_report_vitals"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_f2e3c9ef72123b35fd03dd52bc"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_82989f6294b5c76f0cf6cc3329"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_report_line"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_505f491870aae9c840598431e1"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_abaa6c787fa1a1d1164d779931"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_ff3221a98652540532f013cfb5"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_fe2b1ab8daa98877acae2ff62b"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_1bee5ed0dfe5a342d9296de321"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_report_order"`, undefined);
   }

}

import {MigrationInterface, QueryRunner} from "typeorm";

export class CouriersReturnsReconciliation1795575474914 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        // Phase 25: return records, payout statements and their lines, per-order reconciliation,
        // lost-parcel claims, and the order fields they use. Only adds.
        await queryRunner.query(`CREATE SEQUENCE IF NOT EXISTS "bd_return_number_seq" START WITH 1001`, undefined);
        await queryRunner.query(`CREATE TABLE "bd_order_return" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "returnNumber" character varying(32) NOT NULL, "orderId" integer NOT NULL, "kind" character varying(16) NOT NULL, "status" character varying(12) NOT NULL DEFAULT 'awaiting', "reason" character varying(20), "note" character varying(500) NOT NULL DEFAULT '', "returnCharge" integer, "lines" jsonb NOT NULL DEFAULT '[]', "salesReversed" integer NOT NULL DEFAULT '0', "costReversed" integer DEFAULT '0', "damagedCost" integer DEFAULT '0', "refundDue" integer NOT NULL DEFAULT '0', "day" character varying(10) NOT NULL, "receivedDay" character varying(10), "receivedAt" TIMESTAMP(6), "receivedBy" character varying(120), "id" SERIAL NOT NULL, CONSTRAINT "PK_dd27561bf8428cfce6859c39341" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_b4afc0820d4a560eca17d26b21" ON "bd_order_return" ("returnNumber") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_70d11d2c43236eff9b066e1bd0" ON "bd_order_return" ("orderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_4172ae4b4cd4dc3f0fd646796e" ON "bd_order_return" ("status") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_payout_statement" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "format" character varying(16) NOT NULL, "fileName" character varying(200) NOT NULL, "fileHash" character varying(64) NOT NULL, "rowCount" integer NOT NULL, "matchedCount" integer NOT NULL DEFAULT '0', "unknownCount" integer NOT NULL DEFAULT '0', "duplicateCount" integer NOT NULL DEFAULT '0', "collected" integer NOT NULL DEFAULT '0', "charges" integer NOT NULL DEFAULT '0', "paidOut" integer NOT NULL DEFAULT '0', "importedBy" character varying(120), "postedAccountId" integer, "postedAt" TIMESTAMP(6), "id" SERIAL NOT NULL, CONSTRAINT "PK_e8840ac22d5583a8442b253e1ea" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a109200bdfa954da9a2dcf5525" ON "bd_payout_statement" ("fileHash") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_payout_row" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "statementId" integer NOT NULL, "line" integer NOT NULL, "rowKey" character varying(64) NOT NULL, "consignmentId" character varying(60) NOT NULL, "invoice" character varying(40) NOT NULL DEFAULT '', "match" character varying(12) NOT NULL, "orderId" integer, "bookingId" integer, "collected" integer NOT NULL, "deliveryFee" integer NOT NULL, "codFee" integer NOT NULL, "returnFee" integer NOT NULL, "paidOut" integer NOT NULL, "payoutDate" character varying(40) NOT NULL DEFAULT '', "payoutRef" character varying(60) NOT NULL DEFAULT '', "dismissedAt" TIMESTAMP(6), "dismissedNote" character varying(500), "dismissedBy" character varying(120), "id" SERIAL NOT NULL, CONSTRAINT "PK_1fe580aac4b57b9e550783729f6" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_50470c3466fa3ecaf69becb7ab" ON "bd_payout_row" ("statementId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_da7afc898bb141b5723f8698ad" ON "bd_payout_row" ("rowKey") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_12d69b44386c643aed30b8bed5" ON "bd_payout_row" ("consignmentId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_73eaa9ad46682335d14337a2e3" ON "bd_payout_row" ("match") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_7d3084c45d2a2ae960941f1ba3" ON "bd_payout_row" ("orderId") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_order_reconciliation" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "orderId" integer NOT NULL, "bookingId" integer, "courier" character varying(60) NOT NULL DEFAULT '', "consignmentId" character varying(60) NOT NULL DEFAULT '', "expected" integer NOT NULL, "collected" integer NOT NULL DEFAULT '0', "deliveryFee" integer NOT NULL DEFAULT '0', "codFee" integer NOT NULL DEFAULT '0', "returnFee" integer NOT NULL DEFAULT '0', "paidOut" integer NOT NULL DEFAULT '0', "difference" integer NOT NULL DEFAULT '0', "netRevenue" integer NOT NULL DEFAULT '0', "status" character varying(12) NOT NULL, "decision" character varying(12) NOT NULL DEFAULT '', "decisionNote" character varying(500) NOT NULL DEFAULT '', "decisionBy" character varying(120), "decisionAt" TIMESTAMP(6), "lastPayoutDate" character varying(40) NOT NULL DEFAULT '', "id" SERIAL NOT NULL, CONSTRAINT "PK_0fde71500e902dfba5e306998b9" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_45039ee068cf96e29f2cd2d21c" ON "bd_order_reconciliation" ("orderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_25c7e64f3a2b7bd11838cb3862" ON "bd_order_reconciliation" ("status") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_4f0c2a6b40754fedc8db31ff5e" ON "bd_order_reconciliation" ("decision") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_courier_claim" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "orderId" integer NOT NULL, "bookingId" integer, "courier" character varying(60) NOT NULL DEFAULT '', "consignmentId" character varying(60) NOT NULL DEFAULT '', "status" character varying(12) NOT NULL DEFAULT 'open', "amount" integer NOT NULL DEFAULT '0', "notes" character varying(1000) NOT NULL DEFAULT '', "updatedBy" character varying(120), "id" SERIAL NOT NULL, CONSTRAINT "PK_59e383a7bb7427b55037d823e46" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_7fd22b12917aa7fe3fe599116e" ON "bd_courier_claim" ("orderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_75514283d00b636502432abfa6" ON "bd_courier_claim" ("status") `, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsReplacementofid" integer`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsReplacedbyid" integer`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsKepttotal" integer`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsCourierreturnfee" integer`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsCouriercodfee" integer`, undefined);
        await queryRunner.query(`ALTER TABLE "order_line" ADD "customFieldsDamagedquantity" integer NOT NULL DEFAULT '0'`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_0773c9275f8408a521a8a0f585" ON "order" ("customFieldsReplacementofid") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_0773c9275f8408a521a8a0f585"`, undefined);
        await queryRunner.query(`ALTER TABLE "order_line" DROP COLUMN "customFieldsDamagedquantity"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsCouriercodfee"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsCourierreturnfee"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsKepttotal"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsReplacedbyid"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsReplacementofid"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_75514283d00b636502432abfa6"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_7fd22b12917aa7fe3fe599116e"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_courier_claim"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_4f0c2a6b40754fedc8db31ff5e"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_25c7e64f3a2b7bd11838cb3862"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_45039ee068cf96e29f2cd2d21c"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_order_reconciliation"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_7d3084c45d2a2ae960941f1ba3"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_73eaa9ad46682335d14337a2e3"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_12d69b44386c643aed30b8bed5"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_da7afc898bb141b5723f8698ad"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_50470c3466fa3ecaf69becb7ab"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_payout_row"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_a109200bdfa954da9a2dcf5525"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_payout_statement"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_4172ae4b4cd4dc3f0fd646796e"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_70d11d2c43236eff9b066e1bd0"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_b4afc0820d4a560eca17d26b21"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_order_return"`, undefined);
        await queryRunner.query(`DROP SEQUENCE IF EXISTS "bd_return_number_seq"`, undefined);
   }

}

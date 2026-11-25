import {MigrationInterface, QueryRunner} from "typeorm";

export class MerchandisingTools1795610524197 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_bulk_edit_batch" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "staffName" character varying(120) NOT NULL DEFAULT '', "cells" jsonb NOT NULL DEFAULT '[]', "undoneAt" TIMESTAMP(6), "skipped" jsonb NOT NULL DEFAULT '[]', "id" SERIAL NOT NULL, CONSTRAINT "PK_7e179a963eb448c6be5d08800e2" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE TABLE "bd_product_import" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "fileName" character varying(200) NOT NULL, "staffName" character varying(120) NOT NULL DEFAULT '', "status" character varying(16) NOT NULL, "content" text, "total" integer NOT NULL DEFAULT '0', "processed" integer NOT NULL DEFAULT '0', "created" integer NOT NULL DEFAULT '0', "updated" integer NOT NULL DEFAULT '0', "skipped" integer NOT NULL DEFAULT '0', "failed" integer NOT NULL DEFAULT '0', "lines" jsonb NOT NULL DEFAULT '[]', "ignoredColumns" jsonb NOT NULL DEFAULT '[]', "finishedAt" TIMESTAMP(6), "id" SERIAL NOT NULL, CONSTRAINT "PK_57efa87c2963be4ac56e834149c" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE TABLE "bd_low_stock_notice" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "variantId" integer NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_74e1455ac1aebff9e23599b53cc" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_e9cb0748f1b7b0c8123ab72257" ON "bd_low_stock_notice" ("variantId") `, undefined);
        await queryRunner.query(`ALTER TABLE "product_variant" ADD "customFieldsStockalertquantity" integer`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "product_variant" DROP COLUMN "customFieldsStockalertquantity"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_e9cb0748f1b7b0c8123ab72257"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_low_stock_notice"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_product_import"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_bulk_edit_batch"`, undefined);
   }

}

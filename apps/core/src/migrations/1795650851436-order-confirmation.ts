import {MigrationInterface, QueryRunner} from "typeorm";

export class OrderConfirmation1795650851436 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsDevicehash" character varying(64)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsAddresscheck" character varying(12)`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_8b0637ebe5323cde73f6d9fc50" ON "order" ("customFieldsDevicehash") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_8b0637ebe5323cde73f6d9fc50"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsAddresscheck"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsDevicehash"`, undefined);
   }

}

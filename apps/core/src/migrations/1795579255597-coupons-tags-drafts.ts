import {MigrationInterface, QueryRunner} from "typeorm";

export class CouponsTagsDrafts1795579255597 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsDraftinput" text`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsTags" text`, undefined);
        await queryRunner.query(`ALTER TABLE "customer" ADD "customFieldsTags" text`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "customer" DROP COLUMN "customFieldsTags"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsTags"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsDraftinput"`, undefined);
   }

}

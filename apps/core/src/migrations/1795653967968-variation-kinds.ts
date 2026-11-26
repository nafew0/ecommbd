import {MigrationInterface, QueryRunner} from "typeorm";

export class VariationKinds1795653967968 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "product_option" ADD "customFieldsPosition" integer NOT NULL DEFAULT '0'`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "product_option" DROP COLUMN "customFieldsPosition"`, undefined);
   }

}

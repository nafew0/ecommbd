import {MigrationInterface, QueryRunner} from "typeorm";

export class StoreControls1795646171871 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "cache_purge_request" ADD "hard" boolean NOT NULL DEFAULT false`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "cache_purge_request" DROP COLUMN "hard"`, undefined);
   }

}

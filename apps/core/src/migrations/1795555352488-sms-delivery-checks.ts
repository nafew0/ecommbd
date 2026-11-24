import {MigrationInterface, QueryRunner} from "typeorm";

export class SmsDeliveryChecks1795555352488 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "bd_sms_message" ADD "deliveryChecks" integer NOT NULL DEFAULT '0'`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "bd_sms_message" DROP COLUMN "deliveryChecks"`, undefined);
   }

}

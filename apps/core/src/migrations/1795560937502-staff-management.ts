import {MigrationInterface, QueryRunner} from "typeorm";

export class StaffManagement1795560937502 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_activity_log" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "at" TIMESTAMP(3) NOT NULL, "administratorId" character varying(40), "actorName" character varying(120) NOT NULL, "action" character varying(60) NOT NULL, "entityType" character varying(40) NOT NULL, "entityId" character varying(64) NOT NULL DEFAULT '', "before" text, "after" text, "ip" character varying(45) NOT NULL DEFAULT '', "device" character varying(60) NOT NULL DEFAULT '', "prevHash" character varying(64) NOT NULL, "hash" character varying(64) NOT NULL, "id" SERIAL NOT NULL, CONSTRAINT "PK_ab4d1c1a2162b8a0257bb4a519a" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_af65ea1a93cd2ce3591bd05730" ON "bd_activity_log" ("administratorId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_fc62073e23e141272c02a3dd84" ON "bd_activity_log" ("action") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_2d4b9033025a9cd766215b808c" ON "bd_activity_log" ("at", "id") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_activity_log_anchor" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "hash" character varying(64) NOT NULL, "throughId" integer NOT NULL, "removed" integer NOT NULL DEFAULT '0', "id" SERIAL NOT NULL, CONSTRAINT "PK_e4cdbdfa5f70a0c3171b8193a46" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE TABLE "bd_staff_invite" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "tokenHash" character varying(64) NOT NULL, "contact" character varying(254) NOT NULL, "channel" character varying(8) NOT NULL, "roleId" character varying(40) NOT NULL, "invitedByAdministratorId" character varying(40) NOT NULL, "expiresAt" TIMESTAMP(6) NOT NULL, "acceptedAt" TIMESTAMP(6), "cancelledAt" TIMESTAMP(6), "sends" integer NOT NULL DEFAULT '1', "id" SERIAL NOT NULL, CONSTRAINT "PK_25fd843d7d18c7faa3f1a5d034c" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_79f5c5f5ee3824e8ca4e13721d" ON "bd_staff_invite" ("tokenHash") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_ownership_transfer" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "fromAdministratorId" character varying(40) NOT NULL, "toAdministratorId" character varying(40) NOT NULL, "status" character varying(12) NOT NULL, "offerExpiresAt" TIMESTAMP(6) NOT NULL, "acceptedAt" TIMESTAMP(6), "completeAfter" TIMESTAMP(6), "endedAt" TIMESTAMP(6), "endReason" character varying(40) NOT NULL DEFAULT '', "id" SERIAL NOT NULL, CONSTRAINT "PK_3faf18dc5f62c09694089c61de8" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_4825b23fbb58bd20ecc56818a9" ON "bd_ownership_transfer" ("status") `, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsPickedbyuserid" character varying(40)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsPickedbyname" character varying(120)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsPickedat" TIMESTAMP(6)`, undefined);
        await queryRunner.query(`ALTER TABLE "administrator" ADD "customFieldsDeactivatedat" TIMESTAMP(6)`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_c32bf9583a2e3804838a06aea6" ON "order" ("customFieldsPickedbyuserid") `, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP INDEX "public"."IDX_c32bf9583a2e3804838a06aea6"`, undefined);
        await queryRunner.query(`ALTER TABLE "administrator" DROP COLUMN "customFieldsDeactivatedat"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsPickedat"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsPickedbyname"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsPickedbyuserid"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_4825b23fbb58bd20ecc56818a9"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_ownership_transfer"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_79f5c5f5ee3824e8ca4e13721d"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_staff_invite"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_activity_log_anchor"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_2d4b9033025a9cd766215b808c"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_fc62073e23e141272c02a3dd84"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_af65ea1a93cd2ce3591bd05730"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_activity_log"`, undefined);
   }

}

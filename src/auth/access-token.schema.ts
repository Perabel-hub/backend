import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";

@Schema({ versionKey: false })
export class AccessToken {
  @Prop({ type: String, required: true }) _id!: string;
  @Prop({ type: String, required: true }) userId!: string;
  @Prop({ type: String, required: true }) sessionId!: string;
  @Prop({ type: String, required: true, select: false }) tokenHash!: string;
  @Prop({ type: Date, required: true }) expiresAt!: Date;
}
export const AccessTokenSchema = SchemaFactory.createForClass(AccessToken);
AccessTokenSchema.index({ sessionId: 1 });
AccessTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

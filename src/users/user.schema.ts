import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import type { HydratedDocument } from "mongoose";

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true, versionKey: false })
export class User {
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  userId!: string;

  @Prop({ type: String, trim: true, minlength: 1, maxlength: 16 })
  nickname?: string;

  @Prop({ type: String, trim: true, maxlength: 60 })
  bio?: string;

  @Prop({ type: String })
  profileImageKey?: string;

  @Prop({ type: String, select: false })
  googleSubject?: string;

  @Prop({ type: Object })
  blockControls?: Record<string, unknown>;

  createdAt!: Date;
  updatedAt!: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ userId: 1 }, { unique: true });

UserSchema.index({ googleSubject: 1 }, { unique: true, partialFilterExpression: { googleSubject: { $type: "string" } } });

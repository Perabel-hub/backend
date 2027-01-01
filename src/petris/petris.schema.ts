import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import type { Mode } from "./block-engine.js";

/** A game that was dealt by the server and has not ended yet. */
@Schema({ versionKey: false, collection: "petris_runs" })
export class PetrisRun {
  @Prop({ type: String, required: true }) _id!: string;
  @Prop({ type: String, required: true }) userId!: string;
  @Prop({ type: String, required: true }) mode!: Mode;
  @Prop({ type: Number, required: true }) seed!: number;
  @Prop({ type: Date, required: true }) startedAt!: Date;
  @Prop({ type: Date, required: true }) expiresAt!: Date;
}
export const PetrisRunSchema = SchemaFactory.createForClass(PetrisRun);
PetrisRunSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** The best result of one member in one mode: seconds of a race, otherwise points. */
@Schema({ versionKey: false, collection: "petris_ranks" })
export class PetrisRank {
  @Prop({ type: String, required: true }) userId!: string;
  @Prop({ type: String, required: true }) mode!: Mode;
  @Prop({ type: Number, required: true }) value!: number;
  @Prop({ type: Date, required: true }) at!: Date;
}
export const PetrisRankSchema = SchemaFactory.createForClass(PetrisRank);
PetrisRankSchema.index({ userId: 1, mode: 1 }, { unique: true });
PetrisRankSchema.index({ mode: 1, value: 1, at: 1 });

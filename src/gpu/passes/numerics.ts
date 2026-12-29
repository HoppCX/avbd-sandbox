import { NUMERICS } from '../../sim/defaults.ts';

const f32 = (x: number): string => x.toExponential();

/** The constants of wgsl/stiffness.wgsl. Every kernel that imports it is created with these defines. */
export const STIFFNESS_DEFINES: Record<string, string> = {
  REF_ACCELERATION: f32(NUMERICS.refAcceleration),
  CONTACT_REF_ACCELERATION: f32(NUMERICS.contactRefAcceleration),
  HELD_ACCELERATION_MIN: f32(NUMERICS.heldAccelerationMin),
  HELD_ACCELERATION_MAX: f32(NUMERICS.heldAccelerationMax),
  LOAD_TIME: f32(NUMERICS.loadTime),
  ACROSS_SHARE: f32(NUMERICS.acrossShare),
  RAMP_LENGTH: f32(NUMERICS.rampLength),
  DEEP_PENETRATION: f32(NUMERICS.deepPenetration),
  REPAIR_SPEED: f32(NUMERICS.repairSpeed),
  CONTACT_REPAIR_MAX: f32(NUMERICS.contactRepairMax),
  LINK_REPAIR_MAX: f32(NUMERICS.linkRepairMax),
  FREE_TURN_MAX: f32(NUMERICS.freeTurnMax),
  TURN_MAX: f32(NUMERICS.turnMax),
  CONTACT_WARM_CAP: f32(NUMERICS.contactWarmCap),
  JOINT_WARM_CAP: f32(NUMERICS.jointWarmCap),
  LAMBDA_MAX: f32(NUMERICS.lambdaMax),
};

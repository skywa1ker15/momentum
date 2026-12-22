import type { MaterialId } from "../materials/Materials";
import type { Strength } from "./StressSolver";

export interface StructuralMaterial extends Strength {
  /** Young's modulus, Pa. */
  modulus: number;
  /** Brittle members are crushed to rubble when squeezed too hard; ductile ones only tear loose. */
  brittle: boolean;
}

/**
 * What a sound joint of each material carries. Concrete stands for reinforced concrete (hence
 * its tension) and brick for masonry in weak mortar. The figures are of the order real
 * structures are designed to, chosen so that a building stands with a normal margin of safety.
 */
const MASONRY: StructuralMaterial = { compression: 6e6, tension: 0.35e6, shear: 0.7e6, modulus: 6e9, brittle: true };
const CONCRETE: StructuralMaterial = { compression: 14e6, tension: 4.5e6, shear: 4e6, modulus: 28e9, brittle: true };
// Riveted joints carry about half of what the bars between them do.
const STEEL: StructuralMaterial = { compression: 120e6, tension: 120e6, shear: 70e6, modulus: 200e9, brittle: false };
const TIMBER: StructuralMaterial = { compression: 20e6, tension: 14e6, shear: 3e6, modulus: 10e9, brittle: false };

export function structuralMaterial(id: MaterialId): StructuralMaterial {
  switch (id) {
    case "brick":
      return MASONRY;
    case "steel":
      return STEEL;
    case "wood":
    case "plastic":
      return TIMBER;
    default:
      return CONCRETE;
  }
}

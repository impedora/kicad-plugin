/** Every calculator returns its numbers plus where they came from and when not to trust them. */
export interface Provenance {
  /** Short method name, e.g. "Hammerstad-Jensen (1980)". */
  method: string;
  /** Full citation. */
  source: string;
  /** Validity limits and caveats that apply to THIS input. */
  notes: string[];
}

export interface LineResult extends Provenance {
  z0: number; // Ω
  eeff: number; // effective relative permittivity
}

export interface PairResult extends Provenance {
  zdiff: number;
  zodd: number;
  zeven?: number;
  zcm?: number;
  z0?: number; // single-ended reference
  eeff: number;
}

export interface PublicRule {
  label: string;
  icon: string;
  section: string;
}

export interface PublicOrdinanceRules {
  title: string;
  prohibited: PublicRule[];
  conditional: string[];
  penalties: string[];
  notes?: string[];
}

const ordinance390Rules: PublicOrdinanceRules = {
  title: "The Pambato Reef Marine Sanctuary Ordinance 2008",
  prohibited: [
    { label: "No Fishing", icon: "no_fishing.png", section: "Sec. 5(a)" },
    { label: "No Fish Feeding", icon: "no_fish_feeding.png", section: "Sec. 5(b)" },
    { label: "Restricted Boat Passage", icon: "restricted_boat_passage.png", section: "Sec. 5(c)" },
    { label: "No Anchoring", icon: "no_anchoring.png", section: "Sec. 5(d)" },
    { label: "No Construction", icon: "no_construction.png", section: "Sec. 5(e)" },
    { label: "No Littering", icon: "no_littering.png", section: "Sec. 5(f)" },
    { label: "No Coral Collection", icon: "no_coral_collection.png", section: "Sec. 6" },
  ],
  conditional: ["Scuba diving", "Snorkeling", "Skin diving", "Marine resources photography", "Marine research"],
  penalties: [
    "First offense: P3,000",
    "Second offense: P4,000",
    "Third offense: P5,000 and possible revocation of Mayor's Permit, if applicable",
    "Tools, boats, equipment, and other instruments used may also be confiscated.",
  ],
  notes: ["The ordinance describes a 200 m buffer zone as text; no buffer geometry is displayed here."],
};

export function getPublicOrdinanceRules(ordinanceNumber: string): PublicOrdinanceRules | null {
  return /(?:ordinance\s*(?:no\.?\s*)?)?390/i.test(ordinanceNumber) ? ordinance390Rules : null;
}

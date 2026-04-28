import {
  collection,
  doc,
  getDocs,
  runTransaction,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from "firebase/firestore";

import { db } from "./firebase";

export type PersonnelRole = "MEDICAL" | "FIRE" | "SECURITY" | "GENERAL";
export type IncidentType = "FIRE" | "MEDICAL" | "SECURITY" | "PANIC" | "OTHER";
export type IncidentPriority = "HIGH" | "MEDIUM" | "LOW";
export type IncidentStatus = "ACTIVE" | "RESOLVED";
export type IncidentSource = "gemini" | "fallback";

export interface PersonnelRecord {
  name: string;
  role: PersonnelRole;
  activeIncidents: number;
  available: boolean;
  phone: string;
}

export interface IncidentRecord {
  guestId: string;
  name: string;
  room: string;
  phone?: string;
  transcript: string;
  aiSummary: string;
  shortSummary: string;
  detailedSummary: string;
  responderInstructions: string[];
  victimInstructions: string[];
  type: IncidentType;
  priority: IncidentPriority;
  keywords: string[];
  confidence: number;
  source: IncidentSource;
  status: IncidentStatus;
  assignedTo?: string;
  assignedName?: string;
  assignedRole?: PersonnelRole;
  eta?: string;
  timestamp?: unknown;
  updatedAt?: unknown;
}

export interface IncidentWithId extends IncidentRecord {
  id: string;
}

export interface PersonnelWithId extends PersonnelRecord {
  id: string;
}

const PERSONNEL_COLLECTION = "personnel";
const INCIDENTS_COLLECTION = "incidents";

const DEMO_PERSONNEL: Array<{ id: string; data: PersonnelRecord }> = [
  {
    id: "medical_demo_1",
    data: {
      name: "Dr. Meera Shah",
      role: "MEDICAL",
      activeIncidents: 0,
      available: true,
      phone: "+91 98765 43210",
    },
  },
  {
    id: "fire_demo_1",
    data: {
      name: "Arjun Rao",
      role: "FIRE",
      activeIncidents: 0,
      available: true,
      phone: "+91 98765 43211",
    },
  },
  {
    id: "security_demo_1",
    data: {
      name: "Kabir Singh",
      role: "SECURITY",
      activeIncidents: 0,
      available: true,
      phone: "+91 98765 43212",
    },
  },
  {
    id: "general_demo_1",
    data: {
      name: "Riya Nair",
      role: "GENERAL",
      activeIncidents: 0,
      available: true,
      phone: "+91 98765 43213",
    },
  },
];

const ETA_BY_ROLE: Record<PersonnelRole, string> = {
  MEDICAL: "2 mins",
  FIRE: "2 mins",
  SECURITY: "3 mins",
  GENERAL: "4 mins",
};

function toPersonnelWithId(
  id: string,
  payload: Partial<PersonnelRecord> | undefined,
): PersonnelWithId {
  return {
    id,
    name: payload?.name ?? "Responder",
    role: payload?.role ?? "GENERAL",
    activeIncidents: Number(payload?.activeIncidents ?? 0),
    available: Boolean(payload?.available ?? false),
    phone: payload?.phone ?? "",
  };
}

export function mapIncidentTypeToRole(type?: string): PersonnelRole {
  const normalizedType = `${type ?? ""}`.trim().toUpperCase();

  if (normalizedType === "MEDICAL") {
    return "MEDICAL";
  }

  if (normalizedType === "FIRE") {
    return "FIRE";
  }

  if (normalizedType === "SECURITY") {
    return "SECURITY";
  }

  return "GENERAL";
}

function sortPersonnelForAssignment(left: PersonnelWithId, right: PersonnelWithId) {
  const activeIncidentDiff = left.activeIncidents - right.activeIncidents;
  if (activeIncidentDiff !== 0) {
    return activeIncidentDiff;
  }

  return left.name.localeCompare(right.name);
}

export async function ensurePersonnelSeeded(): Promise<void> {
  const personnelRef = collection(db, PERSONNEL_COLLECTION);
  const snapshot = await getDocs(personnelRef);
  const existingIds = new Set(snapshot.docs.map((documentSnapshot) => documentSnapshot.id));
  const missingPersonnel = DEMO_PERSONNEL.filter((personnel) => !existingIds.has(personnel.id));

  if (missingPersonnel.length === 0) {
    return;
  }

  const batch = writeBatch(db);

  for (const personnel of missingPersonnel) {
    batch.set(doc(db, PERSONNEL_COLLECTION, personnel.id), personnel.data);
  }

  await batch.commit();
}

export async function getPersonnelSnapshot(): Promise<PersonnelWithId[]> {
  await ensurePersonnelSeeded();
  const snapshot = await getDocs(collection(db, PERSONNEL_COLLECTION));

  return snapshot.docs
    .map((documentSnapshot) =>
      toPersonnelWithId(documentSnapshot.id, documentSnapshot.data() as Partial<PersonnelRecord>),
    )
    .sort(sortPersonnelForAssignment);
}

function getCandidateQueue(personnel: PersonnelWithId[], incidentType?: string) {
  const availablePersonnel = personnel.filter((entry) => entry.available);
  const matchedRole = mapIncidentTypeToRole(incidentType);
  const preferredPersonnel = availablePersonnel.filter((entry) => entry.role === matchedRole);
  const pool = preferredPersonnel.length > 0 ? preferredPersonnel : availablePersonnel;

  return [...pool].sort(sortPersonnelForAssignment);
}

async function tryAssignIncident(
  incidentId: string,
  candidate: PersonnelWithId,
): Promise<{ assignedTo: string; assignedName: string; assignedRole: PersonnelRole; eta: string } | null> {
  const incidentRef = doc(db, INCIDENTS_COLLECTION, incidentId);
  const personnelRef = doc(db, PERSONNEL_COLLECTION, candidate.id);

  return runTransaction(db, async (transaction) => {
    const incidentSnapshot = await transaction.get(incidentRef);
    if (!incidentSnapshot.exists()) {
      return null;
    }

    const incident = incidentSnapshot.data() as Partial<IncidentRecord>;
    if (incident.assignedTo) {
      return {
        assignedTo: incident.assignedTo,
        assignedName: incident.assignedName ?? candidate.name,
        assignedRole: incident.assignedRole ?? candidate.role,
        eta: incident.eta ?? ETA_BY_ROLE[incident.assignedRole ?? candidate.role],
      };
    }

    const personnelSnapshot = await transaction.get(personnelRef);
    if (!personnelSnapshot.exists()) {
      return null;
    }

    const personnel = toPersonnelWithId(
      personnelSnapshot.id,
      personnelSnapshot.data() as Partial<PersonnelRecord>,
    );

    if (!personnel.available) {
      return null;
    }

    const nextActiveIncidentCount = personnel.activeIncidents + 1;
    const eta = ETA_BY_ROLE[personnel.role];

    transaction.update(incidentRef, {
      assignedTo: personnel.id,
      assignedName: personnel.name,
      assignedRole: personnel.role,
      eta,
      updatedAt: serverTimestamp(),
    });
    transaction.update(personnelRef, {
      activeIncidents: nextActiveIncidentCount,
    });

    return {
      assignedTo: personnel.id,
      assignedName: personnel.name,
      assignedRole: personnel.role,
      eta,
    };
  });
}

export async function assignIncidentToBestPersonnel(incidentId: string, incidentType?: string) {
  const personnel = await getPersonnelSnapshot();
  const candidates = getCandidateQueue(personnel, incidentType);

  for (const candidate of candidates) {
    const assignment = await tryAssignIncident(incidentId, candidate);
    if (assignment) {
      return assignment;
    }
  }

  return null;
}

export async function resolveIncidentAndReleasePersonnel(incidentId: string) {
  const incidentRef = doc(db, INCIDENTS_COLLECTION, incidentId);

  return runTransaction(db, async (transaction) => {
    const incidentSnapshot = await transaction.get(incidentRef);
    if (!incidentSnapshot.exists()) {
      return false;
    }

    const incident = incidentSnapshot.data() as Partial<IncidentRecord>;
    if (incident.status === "RESOLVED") {
      return false;
    }

    const personnelRef = incident.assignedTo
      ? doc(db, PERSONNEL_COLLECTION, incident.assignedTo)
      : null;
    const personnelSnapshot = personnelRef ? await transaction.get(personnelRef) : null;
    const personnel =
      personnelSnapshot?.exists() && personnelRef
        ? toPersonnelWithId(
            personnelSnapshot.id,
            personnelSnapshot.data() as Partial<PersonnelRecord>,
          )
        : null;

    transaction.update(incidentRef, {
      status: "RESOLVED",
      updatedAt: serverTimestamp(),
    });

    if (personnelRef && personnel) {
      transaction.update(personnelRef, {
        activeIncidents: Math.max(0, personnel.activeIncidents - 1),
      });
    }

    return true;
  });
}

export async function updatePersonnelAvailability(personnelId: string, available: boolean) {
  await updateDoc(doc(db, PERSONNEL_COLLECTION, personnelId), {
    available,
  });
}

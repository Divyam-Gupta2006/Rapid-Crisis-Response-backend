import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  collection,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import {
  BadgeCheck,
  BellRing,
  ClipboardList,
  Phone,
  ShieldCheck,
  UserRound,
} from "lucide-react-native";

import { db } from "../services/firebase";
import {
  IncidentRecord,
  IncidentWithId,
  PersonnelRecord,
  PersonnelWithId,
  ensurePersonnelSeeded,
  resolveIncidentAndReleasePersonnel,
  updatePersonnelAvailability,
} from "../services/personnel";

const STAFF_STORAGE_KEY = "rapid_response_staff_user_id";

function toMillis(value: unknown) {
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  return 0;
}

function sortPersonnel(left: PersonnelWithId, right: PersonnelWithId) {
  if (left.role !== right.role) {
    return left.role.localeCompare(right.role);
  }

  return left.name.localeCompare(right.name);
}

function sortIncidents(left: IncidentWithId, right: IncidentWithId) {
  if (left.status !== right.status) {
    return left.status === "ACTIVE" ? -1 : 1;
  }

  return toMillis(right.timestamp) - toMillis(left.timestamp);
}

function normalizeInstructions(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) {
    return fallback;
  }

  const clean = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim());

  return clean.length > 0 ? clean : fallback;
}

function getPriorityColor(priority?: string) {
  if (priority === "HIGH" || priority === "CRITICAL") {
    return "#FF5C5C";
  }

  if (priority === "MEDIUM") {
    return "#FFB347";
  }

  return "#4ADE80";
}

export default function Staff() {
  const [personnel, setPersonnel] = useState<PersonnelWithId[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [incidents, setIncidents] = useState<IncidentWithId[]>([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);

  const initialIncidentLoadRef = useRef(true);
  const seenIncidentIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let active = true;

    const init = async () => {
      await ensurePersonnelSeeded();
      const storedUserId = await AsyncStorage.getItem(STAFF_STORAGE_KEY);
      if (!active) {
        return;
      }

      unsubscribe = onSnapshot(collection(db, "personnel"), (snapshot) => {
        const nextPersonnel = snapshot.docs
          .map((documentSnapshot) => ({
            id: documentSnapshot.id,
            ...(documentSnapshot.data() as PersonnelRecord),
          }))
          .sort(sortPersonnel);

        setPersonnel(nextPersonnel);
        setCurrentUserId((existingUserId) => {
          if (existingUserId && nextPersonnel.some((entry) => entry.id === existingUserId)) {
            return existingUserId;
          }

          if (storedUserId && nextPersonnel.some((entry) => entry.id === storedUserId)) {
            return storedUserId;
          }

          return nextPersonnel[0]?.id ?? null;
        });
        setLoading(false);
      });
    };

    void init();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!currentUserId) {
      return;
    }

    void AsyncStorage.setItem(STAFF_STORAGE_KEY, currentUserId);
  }, [currentUserId]);

  useEffect(() => {
    if (!currentUserId) {
      setIncidents([]);
      return;
    }

    initialIncidentLoadRef.current = true;
    seenIncidentIdsRef.current = new Set();

    const incidentsQuery = query(
      collection(db, "incidents"),
      where("assignedTo", "==", currentUserId),
    );

    const unsubscribe = onSnapshot(incidentsQuery, (snapshot) => {
      const nextIncidents = snapshot.docs
        .map((documentSnapshot) => ({
          id: documentSnapshot.id,
          ...(documentSnapshot.data() as IncidentRecord),
        }))
        .sort(sortIncidents);

      setIncidents(nextIncidents);
      setSelectedIncidentId((currentSelectedIncidentId) => {
        if (currentSelectedIncidentId && nextIncidents.some((incident) => incident.id === currentSelectedIncidentId)) {
          return currentSelectedIncidentId;
        }

        return nextIncidents[0]?.id ?? null;
      });

      const activeIncidentIds = new Set(
        nextIncidents
          .filter((incident) => incident.status === "ACTIVE")
          .map((incident) => incident.id),
      );

      if (initialIncidentLoadRef.current) {
        seenIncidentIdsRef.current = activeIncidentIds;
        initialIncidentLoadRef.current = false;
        return;
      }

      const newAssignments = nextIncidents.filter(
        (incident) => incident.status === "ACTIVE" && !seenIncidentIdsRef.current.has(incident.id),
      );

      if (newAssignments.length > 0) {
        const incident = newAssignments[0];
        Alert.alert(
          "New Emergency Assigned",
          [
            `${incident.type || "GENERAL"} | ${incident.priority || "LOW"}`,
            incident.shortSummary || incident.aiSummary || "Emergency assignment received",
            `Room ${incident.room || "Unknown"}`,
          ].join("\n"),
        );
      }

      seenIncidentIdsRef.current = activeIncidentIds;
    });

    return () => {
      unsubscribe();
    };
  }, [currentUserId]);

  const currentResponder = useMemo(
    () => personnel.find((entry) => entry.id === currentUserId) ?? null,
    [currentUserId, personnel],
  );

  const selectedIncident = useMemo(
    () => incidents.find((incident) => incident.id === selectedIncidentId) ?? incidents[0] ?? null,
    [incidents, selectedIncidentId],
  );

  const responderInstructions = normalizeInstructions(selectedIncident?.responderInstructions, [
    "Proceed to the incident location and secure the scene.",
    "Confirm the risk level before escalating or resolving.",
  ]);

  const victimInstructions = normalizeInstructions(selectedIncident?.victimInstructions, [
    "Keep the caller calm and away from immediate danger.",
    "Share updates with the guest once help is on the way.",
  ]);

  const handleAvailabilityToggle = async () => {
    if (!currentResponder || availabilityBusy) {
      return;
    }

    setAvailabilityBusy(true);

    try {
      await updatePersonnelAvailability(currentResponder.id, !currentResponder.available);
    } catch (error) {
      console.log("Availability update error:", error);
      Alert.alert("Update failed", "Could not change responder availability.");
    } finally {
      setAvailabilityBusy(false);
    }
  };

  const handleResolveIncident = async () => {
    if (!selectedIncident) {
      return;
    }

    try {
      await resolveIncidentAndReleasePersonnel(selectedIncident.id);
    } catch (error) {
      console.log("Resolve incident error:", error);
      Alert.alert("Resolve failed", "Could not mark this incident as resolved.");
    }
  };

  if (loading) {
    return (
      <View style={styles.loadingState}>
        <ActivityIndicator color="#4ADE80" size="large" />
        <Text style={styles.loadingText}>Loading duty dashboard...</Text>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.headerSub}>RESPONDER OPERATIONS</Text>
            <Text style={styles.title}>Duty Dashboard</Text>
          </View>
          <View style={styles.assignmentBadge}>
            <BellRing color="#4ADE80" size={16} />
            <Text style={styles.assignmentBadgeText}>{incidents.filter((incident) => incident.status === "ACTIVE").length} active</Text>
          </View>
        </View>

        <View style={styles.profileCard}>
          <View style={styles.profileHeader}>
            <View>
              <Text style={styles.cardEyebrow}>CURRENT RESPONDER</Text>
              <Text style={styles.profileName}>{currentResponder?.name || "No responder selected"}</Text>
            </View>
            <TouchableOpacity
              disabled={availabilityBusy || !currentResponder}
              style={[
                styles.availabilityButton,
                currentResponder?.available ? styles.availableButton : styles.unavailableButton,
                availabilityBusy && styles.disabledButton,
              ]}
              onPress={() => void handleAvailabilityToggle()}
            >
              <Text style={styles.availabilityButtonText}>
                {availabilityBusy
                  ? "Saving..."
                  : currentResponder?.available
                    ? "Available"
                    : "Off Duty"}
              </Text>
            </TouchableOpacity>
          </View>

          {currentResponder ? (
            <View style={styles.profileMeta}>
              <View style={styles.metaChip}>
                <BadgeCheck color="#4ADE80" size={14} />
                <Text style={styles.metaChipText}>{currentResponder.role}</Text>
              </View>
              <View style={styles.metaChip}>
                <ClipboardList color="#4ADE80" size={14} />
                <Text style={styles.metaChipText}>{currentResponder.activeIncidents} active incidents</Text>
              </View>
              <View style={styles.metaChip}>
                <Phone color="#4ADE80" size={14} />
                <Text style={styles.metaChipText}>{currentResponder.phone}</Text>
              </View>
            </View>
          ) : null}
        </View>

        <View style={styles.switcherSection}>
          <Text style={styles.sectionTitle}>Responder Profiles</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <View style={styles.switcherRow}>
              {personnel.map((entry) => {
                const isSelected = entry.id === currentUserId;

                return (
                  <TouchableOpacity
                    key={entry.id}
                    style={[styles.responderPill, isSelected && styles.responderPillSelected]}
                    onPress={() => setCurrentUserId(entry.id)}
                  >
                    <UserRound color={isSelected ? "#08140E" : "#4ADE80"} size={16} />
                    <View>
                      <Text style={[styles.responderPillName, isSelected && styles.responderPillNameSelected]}>
                        {entry.name}
                      </Text>
                      <Text style={[styles.responderPillRole, isSelected && styles.responderPillRoleSelected]}>
                        {entry.role}
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </ScrollView>
        </View>

        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Assigned Incidents</Text>
          <Text style={styles.sectionCount}>{incidents.length} total</Text>
        </View>

        {incidents.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>No incidents assigned</Text>
            <Text style={styles.emptyCopy}>
              New emergencies assigned to this responder will appear here in real time.
            </Text>
          </View>
        ) : null}

        {incidents.map((incident) => (
          <TouchableOpacity
            key={incident.id}
            style={[
              styles.incidentCard,
              incident.id === selectedIncident?.id && styles.incidentCardSelected,
            ]}
            onPress={() => setSelectedIncidentId(incident.id)}
            activeOpacity={0.9}
          >
            <View style={styles.incidentTopRow}>
              <View>
                <Text style={styles.incidentTitle}>{incident.shortSummary || incident.aiSummary}</Text>
                <Text style={styles.incidentSubtitle}>
                  {incident.type} | Room {incident.room || "Unknown"}
                </Text>
              </View>
              <View
                style={[
                  styles.priorityBadge,
                  { backgroundColor: getPriorityColor(incident.priority) },
                ]}
              >
                <Text style={styles.priorityText}>{incident.priority || "LOW"}</Text>
              </View>
            </View>
            <Text style={styles.incidentStatus}>
              {incident.status === "ACTIVE" ? "Active assignment" : "Resolved"}
            </Text>
          </TouchableOpacity>
        ))}

        {selectedIncident ? (
          <View style={styles.detailCard}>
            <View style={styles.detailHeader}>
              <View>
                <Text style={styles.cardEyebrow}>FULL DETAILS</Text>
                <Text style={styles.detailTitle}>{selectedIncident.shortSummary || selectedIncident.aiSummary}</Text>
              </View>
              <View
                style={[
                  styles.priorityBadge,
                  { backgroundColor: getPriorityColor(selectedIncident.priority) },
                ]}
              >
                <Text style={styles.priorityText}>{selectedIncident.priority || "LOW"}</Text>
              </View>
            </View>

            <View style={styles.detailGrid}>
              <Text style={styles.detailMeta}>Caller: {selectedIncident.name || "Guest"}</Text>
              <Text style={styles.detailMeta}>Room: {selectedIncident.room || "Unknown"}</Text>
              <Text style={styles.detailMeta}>
                Assigned Staff: {selectedIncident.assignedName || currentResponder?.name || "Responder"}
              </Text>
              <Text style={styles.detailMeta}>
                Role Match: {selectedIncident.assignedRole || currentResponder?.role || "GENERAL"}
              </Text>
            </View>

            <View style={styles.block}>
              <Text style={styles.blockTitle}>Transcript</Text>
              <Text style={styles.blockBody}>{selectedIncident.transcript || "No transcript captured."}</Text>
            </View>

            <View style={styles.block}>
              <Text style={styles.blockTitle}>Summary</Text>
              <Text style={styles.blockBody}>
                {selectedIncident.detailedSummary || selectedIncident.aiSummary || "No summary available."}
              </Text>
            </View>

            <View style={styles.block}>
              <Text style={styles.blockTitle}>Responder Instructions</Text>
              {responderInstructions.map((step, index) => (
                <Text key={`${selectedIncident.id}-responder-${index}`} style={styles.listItem}>
                  {index + 1}. {step}
                </Text>
              ))}
            </View>

            <View style={styles.block}>
              <Text style={styles.blockTitle}>Instructions for User</Text>
              {victimInstructions.map((step, index) => (
                <Text key={`${selectedIncident.id}-victim-${index}`} style={styles.listItem}>
                  {index + 1}. {step}
                </Text>
              ))}
            </View>

            {selectedIncident.status === "ACTIVE" ? (
              <TouchableOpacity style={styles.resolveButton} onPress={() => void handleResolveIncident()}>
                <ShieldCheck color="#4ADE80" size={18} />
                <Text style={styles.resolveText}>Mark Incident Resolved</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#06110B",
  },
  loadingState: {
    flex: 1,
    backgroundColor: "#06110B",
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    color: "#D3E9DD",
    marginTop: 14,
    fontSize: 15,
    fontWeight: "700",
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 40,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 20,
  },
  headerSub: {
    color: "#77A590",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.8,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "900",
    marginTop: 6,
  },
  assignmentBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: "rgba(74, 222, 128, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.22)",
  },
  assignmentBadgeText: {
    color: "#4ADE80",
    fontSize: 11,
    fontWeight: "900",
  },
  profileCard: {
    backgroundColor: "#0D1A13",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.16)",
    padding: 20,
    marginBottom: 20,
  },
  profileHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  cardEyebrow: {
    color: "#82B79E",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.4,
  },
  profileName: {
    color: "#FFFFFF",
    fontSize: 24,
    fontWeight: "900",
    marginTop: 6,
  },
  availabilityButton: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    minWidth: 102,
    alignItems: "center",
  },
  availableButton: {
    backgroundColor: "#4ADE80",
  },
  unavailableButton: {
    backgroundColor: "#8A2330",
  },
  disabledButton: {
    opacity: 0.55,
  },
  availabilityButtonText: {
    color: "#06110B",
    fontSize: 12,
    fontWeight: "900",
  },
  profileMeta: {
    gap: 10,
    marginTop: 16,
  },
  metaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaChipText: {
    color: "#D3E9DD",
    fontSize: 13,
    fontWeight: "700",
  },
  switcherSection: {
    marginBottom: 20,
  },
  switcherRow: {
    flexDirection: "row",
    gap: 12,
    paddingTop: 12,
  },
  responderPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.18)",
    backgroundColor: "#0B1711",
  },
  responderPillSelected: {
    backgroundColor: "#4ADE80",
    borderColor: "#4ADE80",
  },
  responderPillName: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
  },
  responderPillNameSelected: {
    color: "#08140E",
  },
  responderPillRole: {
    color: "#82B79E",
    fontSize: 11,
    fontWeight: "700",
    marginTop: 2,
  },
  responderPillRoleSelected: {
    color: "#1A4A33",
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 12,
  },
  sectionTitle: {
    color: "#FFFFFF",
    fontSize: 17,
    fontWeight: "800",
  },
  sectionCount: {
    color: "#82B79E",
    fontSize: 12,
    fontWeight: "800",
  },
  emptyCard: {
    backgroundColor: "#0B1711",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.12)",
    padding: 22,
    marginBottom: 18,
  },
  emptyTitle: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
  },
  emptyCopy: {
    color: "#9BC3AF",
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
  },
  incidentCard: {
    backgroundColor: "#0B1711",
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.08)",
    padding: 16,
    marginBottom: 12,
  },
  incidentCardSelected: {
    borderColor: "#4ADE80",
    backgroundColor: "#102119",
  },
  incidentTopRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  incidentTitle: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "800",
    flexShrink: 1,
  },
  incidentSubtitle: {
    color: "#9BC3AF",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 6,
  },
  incidentStatus: {
    color: "#82B79E",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 12,
  },
  priorityBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  priorityText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  detailCard: {
    backgroundColor: "#0D1A13",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.16)",
    padding: 20,
    marginTop: 12,
  },
  detailHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 12,
  },
  detailTitle: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "900",
    marginTop: 6,
    flexShrink: 1,
  },
  detailGrid: {
    gap: 8,
    marginTop: 18,
  },
  detailMeta: {
    color: "#D3E9DD",
    fontSize: 13,
    fontWeight: "700",
  },
  block: {
    marginTop: 18,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.07)",
  },
  blockTitle: {
    color: "#82B79E",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1,
    marginBottom: 10,
  },
  blockBody: {
    color: "#F3FBF6",
    fontSize: 14,
    lineHeight: 21,
    fontWeight: "600",
  },
  listItem: {
    color: "#F3FBF6",
    fontSize: 14,
    lineHeight: 22,
    marginBottom: 8,
  },
  resolveButton: {
    marginTop: 22,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.24)",
    backgroundColor: "rgba(74, 222, 128, 0.08)",
    paddingVertical: 15,
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  resolveText: {
    color: "#4ADE80",
    fontSize: 14,
    fontWeight: "900",
  },
});

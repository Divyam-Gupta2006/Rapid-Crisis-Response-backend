import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from "firebase/firestore";

import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

import {
  AlertTriangle,
  BrainCircuit,
  DoorOpen,
  Megaphone,
  ShieldCheck,
  Siren,
  User,
} from "lucide-react-native";

import { db } from "../services/firebase";
import {
  IncidentRecord,
  IncidentWithId,
  assignIncidentToBestPersonnel,
  ensurePersonnelSeeded,
  resolveIncidentAndReleasePersonnel,
} from "../services/personnel";

type ToastState = {
  message: string;
  tone: "success" | "error";
} | null;

function toMillis(value: unknown) {
  if (value && typeof value === "object" && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  return 0;
}

function sortIncidents(left: IncidentWithId, right: IncidentWithId) {
  if (left.status !== right.status) {
    return left.status === "ACTIVE" ? -1 : 1;
  }

  return toMillis(right.timestamp) - toMillis(left.timestamp);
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

export default function Manager() {
  const [incidents, setIncidents] = useState<IncidentWithId[]>([]);
  const [message, setMessage] = useState("");
  const [broadcastBusy, setBroadcastBusy] = useState(false);
  const [evacuationActive, setEvacuationActive] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);

  const assigningIdsRef = useRef<Set<string>>(new Set());
  const broadcastCooldownRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (nextToast: Exclude<ToastState, null>) => {
    setToast(nextToast);

    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }

    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 2200);
  };

  useEffect(() => {
    void ensurePersonnelSeeded();

    const incidentUnsubscribe = onSnapshot(collection(db, "incidents"), (snapshot) => {
      const nextIncidents = snapshot.docs
        .map((documentSnapshot) => ({
          id: documentSnapshot.id,
          ...(documentSnapshot.data() as IncidentRecord),
        }))
        .sort(sortIncidents);

      setIncidents(nextIncidents);

      for (const incident of nextIncidents) {
        if (incident.status !== "ACTIVE" || incident.assignedTo || assigningIdsRef.current.has(incident.id)) {
          continue;
        }

        assigningIdsRef.current.add(incident.id);

        void assignIncidentToBestPersonnel(incident.id, incident.type).finally(() => {
          assigningIdsRef.current.delete(incident.id);
        });
      }
    });

    const broadcastUnsubscribe = onSnapshot(
      query(collection(db, "broadcast"), orderBy("createdAt", "desc"), limit(12)),
      (snapshot) => {
        if (snapshot.empty) {
          setEvacuationActive(false);
          return;
        }

        const latestEvacuation = snapshot.docs.find((documentSnapshot) => {
          const data = documentSnapshot.data() as { type?: string };
          return (data.type ?? "").toUpperCase() === "EVACUATE";
        });

        if (!latestEvacuation) {
          setEvacuationActive(false);
          return;
        }

        const data = latestEvacuation.data() as { active?: boolean };
        setEvacuationActive(data.active !== false);
      },
    );

    return () => {
      incidentUnsubscribe();
      broadcastUnsubscribe();

      if (broadcastCooldownRef.current) {
        clearTimeout(broadcastCooldownRef.current);
      }

      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const startBroadcastCooldown = () => {
    if (broadcastCooldownRef.current) {
      clearTimeout(broadcastCooldownRef.current);
    }

    broadcastCooldownRef.current = setTimeout(() => {
      setBroadcastBusy(false);
    }, 2000);
  };

  const sendWarningBroadcast = async () => {
    if (broadcastBusy) {
      return;
    }

    setBroadcastBusy(true);

    const payload = {
      type: "WARNING",
      message: message.trim() || "Stay alert and await further instructions",
      active: true,
      createdAt: serverTimestamp(),
    };

    try {
      await addDoc(collection(db, "broadcast"), payload);
      setMessage("");

      showToast({
        message: "Warning broadcast sent",
        tone: "success",
      });
    } catch (error) {
      console.log("Broadcast error:", error);
      showToast({
        message: "Broadcast failed",
        tone: "error",
      });
    } finally {
      startBroadcastCooldown();
    }
  };

  const toggleEvacuationBroadcast = async () => {
    if (broadcastBusy) {
      return;
    }

    setBroadcastBusy(true);
    const nextEvacuationState = !evacuationActive;

    const payload = {
      type: "EVACUATE",
      message: nextEvacuationState ? "Evacuate immediately" : "Evacuation cleared",
      active: nextEvacuationState,
      createdAt: serverTimestamp(),
    };

    try {
      await addDoc(collection(db, "broadcast"), payload);
      setEvacuationActive(nextEvacuationState);

      showToast({
        message: nextEvacuationState ? "Evacuation alert turned on" : "Evacuation alert turned off",
        tone: "success",
      });
    } catch (error) {
      console.log("Broadcast error:", error);
      showToast({
        message: "Broadcast failed",
        tone: "error",
      });
    } finally {
      startBroadcastCooldown();
    }
  };

  const handleResolveIncident = async (incidentId: string) => {
    try {
      await resolveIncidentAndReleasePersonnel(incidentId);
      showToast({
        message: "Incident marked resolved",
        tone: "success",
      });
    } catch (error) {
      console.log("Resolve incident error:", error);
      showToast({
        message: "Could not resolve incident",
        tone: "error",
      });
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />

      {toast ? (
        <View
          style={[
            styles.toast,
            toast.tone === "success" ? styles.toastSuccess : styles.toastError,
          ]}
        >
          <Text style={styles.toastText}>{toast.message}</Text>
        </View>
      ) : null}

      <View style={styles.header}>
        <View>
          <Text style={styles.headerSub}>EMERGENCY OPERATIONS</Text>
          <Text style={styles.title}>Command Center</Text>
        </View>
        <View style={styles.liveBadge}>
          <ActivityIndicator color="#4ADE80" size="small" />
          <Text style={styles.liveText}>LIVE</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.broadcastCard}>
          <View style={styles.sectionHeader}>
            <Megaphone color="#FFB347" size={18} />
            <Text style={styles.sectionTitle}>BUILDING BROADCAST</Text>
          </View>

          <Text style={styles.sectionCopy}>
            Warnings use your custom message. Evacuation is now a manager toggle that can be turned on or off.
          </Text>

          <TextInput
            placeholder="Custom warning message"
            placeholderTextColor="#5A5A5A"
            style={styles.input}
            value={message}
            onChangeText={setMessage}
            multiline
          />

          <View style={styles.row}>
            <TouchableOpacity
              disabled={broadcastBusy}
              style={[
                styles.button,
                styles.warningButton,
                broadcastBusy && styles.buttonDisabled,
              ]}
              onPress={() => void sendWarningBroadcast()}
            >
              <AlertTriangle color="#1E1400" size={18} />
              <Text style={[styles.buttonText, styles.warningButtonText]}>
                {broadcastBusy ? "Cooldown" : "Warning"}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              disabled={broadcastBusy}
              style={[
                styles.button,
                styles.evacuationButton,
                evacuationActive && styles.evacuationButtonActive,
                broadcastBusy && styles.buttonDisabled,
              ]}
              onPress={() => void toggleEvacuationBroadcast()}
            >
              <DoorOpen color="#FFFFFF" size={18} />
              <Text style={styles.buttonText}>
                {broadcastBusy ? "Cooldown" : evacuationActive ? "Stop Evacuation" : "Start Evacuation"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.feedHeader}>
          <Siren color="#FF5C5C" size={18} />
          <Text style={styles.sectionTitle}>REAL-TIME INCIDENT FEED</Text>
        </View>

        {incidents.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>No incidents right now</Text>
            <Text style={styles.emptyCopy}>New emergencies will appear here in real time.</Text>
          </View>
        ) : null}

        {incidents.map((incident) => (
          <View
            key={incident.id}
            style={[
              styles.incidentCard,
              incident.status === "RESOLVED" && styles.resolvedIncidentCard,
            ]}
          >
            <View style={styles.row}>
              <View style={styles.userInfo}>
                <View style={styles.avatar}>
                  <User color="#FFFFFF" size={20} />
                </View>
                <View>
                  <Text style={styles.name}>{incident.name || "Guest"}</Text>
                  <Text style={styles.room}>Room {incident.room || "Unknown"}</Text>
                </View>
              </View>

              <View
                style={[
                  styles.statusTag,
                  incident.status === "ACTIVE" ? styles.activeStatusTag : styles.resolvedStatusTag,
                ]}
              >
                <Text
                  style={[
                    styles.statusTagText,
                    incident.status === "ACTIVE" ? styles.activeStatusText : styles.resolvedStatusText,
                  ]}
                >
                  {incident.status}
                </Text>
              </View>
            </View>

            <View style={styles.analysisCard}>
              <View style={styles.analysisHeader}>
                <View style={styles.analysisTitleRow}>
                  <BrainCircuit color="#4ADE80" size={14} />
                  <Text style={styles.analysisTitle}>AI ANALYSIS</Text>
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

              <Text style={styles.summaryText}>
                {incident.detailedSummary || incident.aiSummary || "Processing incident details..."}
              </Text>

              <Text style={styles.transcriptText}>
                Transcript: {incident.transcript || "No transcript available"}
              </Text>

              <Text style={styles.metaText}>Type: {incident.type || "OTHER"}</Text>
              <Text style={styles.metaText}>
                Assigned: {incident.assignedName || "Dispatching..."}
                {incident.assignedRole ? ` (${incident.assignedRole})` : ""}
              </Text>
            </View>

            {incident.status === "ACTIVE" ? (
              <TouchableOpacity
                style={styles.resolveButton}
                onPress={() => void handleResolveIncident(incident.id)}
              >
                <ShieldCheck color="#4ADE80" size={18} />
                <Text style={styles.resolveText}>Mark as Resolved</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#050505",
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 18,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  headerSub: {
    color: "#6E6E6E",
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
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.25)",
    backgroundColor: "rgba(74, 222, 128, 0.1)",
    gap: 8,
  },
  liveText: {
    color: "#4ADE80",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 40,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  sectionTitle: {
    color: "#D6D6D6",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1.4,
  },
  sectionCopy: {
    color: "#8A8A8A",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 12,
    marginBottom: 14,
  },
  broadcastCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 26,
    borderWidth: 1,
    borderColor: "#1D1D1D",
    padding: 20,
    marginBottom: 24,
  },
  input: {
    backgroundColor: "#131313",
    color: "#FFFFFF",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#232323",
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 72,
    fontSize: 15,
    textAlignVertical: "top",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  button: {
    flex: 1,
    paddingVertical: 15,
    borderRadius: 16,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    marginTop: 16,
  },
  warningButton: {
    backgroundColor: "#FFB347",
  },
  evacuationButton: {
    backgroundColor: "#D90429",
  },
  evacuationButtonActive: {
    backgroundColor: "#7A0016",
  },
  buttonDisabled: {
    opacity: 0.55,
  },
  buttonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
  warningButtonText: {
    color: "#1E1400",
  },
  feedHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 14,
  },
  emptyCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "#1D1D1D",
    padding: 24,
    marginBottom: 18,
  },
  emptyTitle: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
  },
  emptyCopy: {
    color: "#8A8A8A",
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
  },
  incidentCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#1D1D1D",
    padding: 20,
    marginBottom: 16,
  },
  resolvedIncidentCard: {
    opacity: 0.72,
  },
  userInfo: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "#1B1B1B",
    borderWidth: 1,
    borderColor: "#2A2A2A",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 12,
  },
  name: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
  },
  room: {
    color: "#8A8A8A",
    fontSize: 12,
    fontWeight: "600",
    marginTop: 2,
  },
  statusTag: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  activeStatusTag: {
    backgroundColor: "rgba(217, 4, 41, 0.16)",
  },
  resolvedStatusTag: {
    backgroundColor: "rgba(74, 222, 128, 0.12)",
  },
  statusTagText: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.8,
  },
  activeStatusText: {
    color: "#FF6B77",
  },
  resolvedStatusText: {
    color: "#4ADE80",
  },
  analysisCard: {
    marginTop: 16,
    padding: 16,
    borderRadius: 18,
    backgroundColor: "rgba(74, 222, 128, 0.05)",
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.14)",
  },
  analysisHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  analysisTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  analysisTitle: {
    color: "#4ADE80",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1,
  },
  priorityBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  priorityText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  summaryText: {
    color: "#F2F2F2",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 21,
  },
  transcriptText: {
    color: "#A1A1A1",
    fontSize: 13,
    lineHeight: 19,
    marginTop: 10,
  },
  metaText: {
    color: "#777777",
    fontSize: 12,
    fontWeight: "700",
    marginTop: 8,
  },
  resolveButton: {
    marginTop: 18,
    backgroundColor: "rgba(74, 222, 128, 0.08)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.2)",
    paddingVertical: 14,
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
  toast: {
    position: "absolute",
    top: 58,
    left: 20,
    right: 20,
    zIndex: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  toastSuccess: {
    backgroundColor: "#10331F",
    borderColor: "#1E6E42",
  },
  toastError: {
    backgroundColor: "#371015",
    borderColor: "#8A2330",
  },
  toastText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
  },
});

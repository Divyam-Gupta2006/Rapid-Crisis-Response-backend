// FINAL CLEAN VERSION — UI UNCHANGED + LOGIC FIXED + SMS TO 112

import { classifyWithFallback } from "../services/fallback/emergencyAI";
import React, { useEffect, useRef, useState } from "react";
import {
  SafeAreaView,
  Text,
  TouchableOpacity,
  View,
  StyleSheet,
  StatusBar,
  Animated,
  ActivityIndicator,
  Dimensions,
} from "react-native";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Audio } from "expo-av";
import {
  ShieldAlert,
  User,
  Clock,
  PhoneCall,
  CheckCircle2,
  Mic,
  BrainCircuit,
  MessageSquare,
  MapPin,
  Send,
} from "lucide-react-native";

import {
  addDoc,
  collection,
  serverTimestamp,
  onSnapshot,
  query,
  where,
  updateDoc,
  doc,
} from "firebase/firestore";

import { db } from "../services/firebase";
import { processVoice } from "../services/voiceai/processVoice";
import { sendEmergencySMS } from "../services/emergencySMS";

const { width } = Dimensions.get("window");

// 🔥 Gemini cooldown protection
let geminiBlockedUntil = 0;

export default function Guest() {
  const [user, setUser] = useState<any>({});
  const [sosActive, setSosActive] = useState(false);
  const [recording, setRecording] = useState<any>(null);
  const [isHolding, setIsHolding] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [myIncident, setMyIncident] = useState<any>(null);

  const [lastTranscript, setLastTranscript] = useState("");
  const [lastAI, setLastAI] = useState<any>(null);

  // 📱 SMS state
  const [smsStatus, setSmsStatus] = useState<"idle" | "sending" | "sent" | "opened" | "failed">("idle");
  const [smsMessage, setSmsMessage] = useState("");
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const holdScale = useRef(new Animated.Value(1)).current;

  // 🔹 Animation
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.2,
          duration: 1000,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1000,
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, []);

  // 🔹 Load user + listener
  useEffect(() => {
    const init = async () => {
      const data = await AsyncStorage.getItem("user");
      if (!data) return;

      const parsed = JSON.parse(data);
      setUser(parsed);

      const q = query(
        collection(db, "incidents"),
        where("guestId", "==", parsed.guestId),
        where("status", "==", "ACTIVE"),
      );

      onSnapshot(q, (snap) => {
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          const data = docSnap.data();

          setMyIncident({ id: docSnap.id, ...data });
          setLastTranscript(data.transcript || "");
          setLastAI({
            aiSummary: data.aiSummary,
            type: data.type,
            priority: data.priority,
            source: data.source,
          });

          setSosActive(true);
        } else {
          setSosActive(false);
          setMyIncident(null);
        }
      });
    };

    init();
  }, []);

  // 🎤 Recording
  const startRecording = async () => {
    if (recording) return;

    const permission = await Audio.requestPermissionsAsync();
    if (!permission.granted) return;

    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
    });

    const { recording: newRecording } = await Audio.Recording.createAsync(
      Audio.RecordingOptionsPresets.HIGH_QUALITY,
    );

    setRecording(newRecording);
  };

  const stopRecording = async () => {
    if (!recording) return null;

    try {
      await recording.stopAndUnloadAsync();
      return recording.getURI();
    } catch(e) {
      console.log("Stop recording error:", e);
      return null;
    } finally {
      setRecording(null);
    }
  };

  // 🧠 GEMINI + FALLBACK
  const callGemini = async (text: string, retry = 0) => {
    const safeText = text || "";

    // 🔥 cooldown check
    if (Date.now() < geminiBlockedUntil) {
      return {
        ...processVoice(safeText),
        source: "fallback",
      };
    }

    const models = ["gemini-2.5-flash", "gemini-2.0-flash"];
    const model = models[retry] || models[0];

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1/models/${model}:generateContent?key=AIzaSyA3Rb1lJOOeTkdwnxvilQgeUArLEBPm-9Q`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `Return ONLY JSON.

Transcript:
"${safeText}"

{
"type": "",
"priority": "",
"summary": "",
"keywords": []
}`,
                  },
                ],
              },
            ],
          }),
        },
      );

      const data = await res.json();
      console.log("RAW GEMINI:", data);

      // 🔥 handle API errors
      if (data.error) {
        if (data.error.code === 429) {
          geminiBlockedUntil = Date.now() + 20000;
        }

        if (retry < 1) {
          return await callGemini(safeText, retry + 1);
        }

        throw new Error(data.error.message);
      }

      if (!data.candidates?.length) throw new Error("No candidates");

      let output = data.candidates[0]?.content?.parts?.[0]?.text;
      if (!output) throw new Error("Empty output");

      output = output
        .replace(/```json|```/g, "")
        .replace(/^[^{]*/, "")
        .replace(/[^}]*$/, "")
        .trim();

      const parsed = JSON.parse(output);

      return {
        type: parsed.type || "GENERAL",
        priority: parsed.priority || "LOW",
        aiSummary: parsed.summary || "",
        keywords: parsed.keywords || [],
        source: "gemini",
      };
    } catch (e) {
      console.log("Gemini failed → fallback", e);

      return {
        ...processVoice(safeText),
        keywords: [],
        source: "fallback",
      };
    }
  };

  // 🚨 SOS
  const triggerSOS = async () => {
    
    if (!user?.guestId || sosActive || isProcessing) return;

    setIsProcessing(true);
    setSosActive(true);

    try {
      //====
      const uri = await stopRecording();

      console.log("Recording URI:", uri);

      let transcript = "Manual trigger";

      if (uri) {
        try {
          const formData = new FormData();

          formData.append("audio", {
            uri,
            name: "audio.wav",
            type: "audio/wav",
          } as unknown as Blob);
          const res = await fetch("http://192.168.106.1:5000/transcribe", {
            method: "POST",
            body: formData,
          });

          const data = await res.json();
          console.log("WHISPER RESPONSE:", data);

          transcript = data.normalized || data.transcript;

        } catch (e) {
          console.log("WHISPER ERROR:", e);
        }
      } else {
        console.log("❌ No audio recorded");
      }
      // 🧠 RUN AI (Gemini + fallback)
      const aiResult = await callGemini(transcript);

      // 🔥 UPDATE UI
      setLastTranscript(transcript);
      setLastAI(aiResult);

      // 🔥 SAVE TO FIREBASE
      await addDoc(collection(db, "incidents"), {
        guestId: user.guestId,
        name: user.name,
        room: user.room,
        transcript,
        aiSummary: aiResult.aiSummary,
        type: aiResult.type,
        priority: aiResult.priority,
        keywords: aiResult.keywords,
        source: aiResult.source,
        status: "ACTIVE",
        timestamp: serverTimestamp(),
      });

      // 📱 SEND EMERGENCY SMS TO 112
      setSmsStatus("sending");
      try {
        const smsResult = await sendEmergencySMS({
          userName: user.name || "Guest",
          room: user.room || "Unknown",
          transcript,
          aiType: aiResult.type || "EMERGENCY",
          aiPriority: aiResult.priority || "HIGH",
          aiSummary: aiResult.aiSummary || "Emergency reported",
        });

        if (smsResult.location) {
          setGpsCoords(smsResult.location);
        }

        if (smsResult.smsSent) {
          setSmsStatus("sent");
          setSmsMessage("Emergency SMS sent to 112");
        } else if (smsResult.success) {
          setSmsStatus("opened");
          setSmsMessage("SMS ready — tap send to alert 112");
        } else {
          setSmsStatus("failed");
          setSmsMessage(smsResult.message);
        }

        console.log("📱 SMS Result:", smsResult);
      } catch (smsErr) {
        console.log("📱 SMS Error:", smsErr);
        setSmsStatus("failed");
        setSmsMessage("Could not send SMS");
      }
    } catch (e) {
      console.log("SOS error:", e);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleHoldStart = async () => {
    if (recording) return;
    setIsHolding(true);
    Animated.spring(holdScale, { toValue: 0.9, useNativeDriver: true }).start();
    await startRecording();
  };

  const handleHoldEnd = async () => {
    if (!isHolding) return;

    setIsHolding(false);
    Animated.spring(holdScale, { toValue: 1, useNativeDriver: true }).start();

    await triggerSOS(); // keep this
  };

  const markSafe = async () => {
    if (myIncident?.id) {
      await updateDoc(doc(db, "incidents", myIncident.id), {
        status: "RESOLVED",
      });
    }
    setSosActive(false);
    setSmsStatus("idle");
    setSmsMessage("");
    setGpsCoords(null);
  };

  // 📱 Retry SMS
  const retrySMS = async () => {
    if (!lastAI || !lastTranscript) return;
    setSmsStatus("sending");
    try {
      const smsResult = await sendEmergencySMS({
        userName: user.name || "Guest",
        room: user.room || "Unknown",
        transcript: lastTranscript,
        aiType: lastAI.type || "EMERGENCY",
        aiPriority: lastAI.priority || "HIGH",
        aiSummary: lastAI.aiSummary || "Emergency reported",
      });

      if (smsResult.location) setGpsCoords(smsResult.location);
      if (smsResult.smsSent) {
        setSmsStatus("sent");
        setSmsMessage("Emergency SMS sent to 112");
      } else if (smsResult.success) {
        setSmsStatus("opened");
        setSmsMessage("SMS ready — tap send to alert 112");
      } else {
        setSmsStatus("failed");
        setSmsMessage(smsResult.message);
      }
    } catch (e) {
      setSmsStatus("failed");
      setSmsMessage("Could not send SMS");
    }
  };

  const getPriorityColor = (p: string) => {
    if (p === "HIGH") return "#FF3B30";
    if (p === "MEDIUM") return "#FF9500";
    return "#4ADE80";
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />

      <SafeAreaView style={styles.safeArea}>
        {/* TOP BRANDING */}
        <View style={styles.header}>
          <View>
            <Text style={styles.headerSub}>
              LOCATION: ROOM {user?.room || "---"}
            </Text>
            <Text style={styles.title}>{user?.name || "Guest"}</Text>
          </View>
          <View
            style={[
              styles.statusBadge,
              { borderColor: sosActive ? "#D90429" : "#4ADE80" },
            ]}
          >
            <View
              style={[
                styles.dot,
                { backgroundColor: sosActive ? "#D90429" : "#4ADE80" },
              ]}
            />
            <Text
              style={[
                styles.statusText,
                { color: sosActive ? "#D90429" : "#4ADE80" },
              ]}
            >
              {sosActive ? "EMERGENCY" : "ENCRYPTED"}
            </Text>
          </View>
        </View>

        <View style={styles.mainContent}>
          {!sosActive ? (
            <View style={styles.centerBox}>
              <View style={styles.sosContainer}>
                {/* Animated Ripple */}
                <Animated.View
                  style={[
                    styles.sosHalo,
                    {
                      transform: [{ scale: pulseAnim }],
                      opacity: isHolding ? 0 : 0.4,
                    },
                  ]}
                />

                <Animated.View style={{ transform: [{ scale: holdScale }] }}>
                  <TouchableOpacity
                    activeOpacity={1}
                    style={[styles.sos, isHolding && styles.sosHolding]}
                    onPressIn={handleHoldStart}
                    onPressOut={handleHoldEnd}
                  >
                    {isHolding ? (
                      <ActivityIndicator color="#fff" size="large" />
                    ) : (
                      <ShieldAlert color="#fff" size={56} strokeWidth={2.5} />
                    )}
                    <Text style={styles.sosText}>
                      {isHolding ? "LISTENING" : "SOS"}
                    </Text>
                  </TouchableOpacity>
                </Animated.View>
              </View>

              <View style={styles.instructionContainer}>
                <Mic color="#666" size={16} />
                <Text style={styles.instruction}>
                  Hold for 1.5s to describe emergency
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.activeContainer}>
              <Text style={styles.alertHeader}>HELP IS COMING</Text>
              <Text style={styles.alertSub}>
                Real-time location tracking active.
              </Text>

              {/* AI ANALYSIS GLASS CARD */}
              <View style={styles.aiBox}>
                <View style={styles.aiHeader}>
                  <BrainCircuit color="#4ADE80" size={16} />
                  <Text style={styles.aiTitle}>AI SITUATION ANALYSIS</Text>
                  <View
                    style={[
                      styles.priorityTag,
                      { backgroundColor: getPriorityColor(lastAI?.priority) },
                    ]}
                  >
                    <Text style={styles.priorityText}>
                      {lastAI?.priority || "LOW"}
                    </Text>
                  </View>
                </View>

                <View style={styles.transcriptContainer}>
                  <Text style={styles.transcriptLabel}>TRANSCRIPT</Text>
                  <Text style={styles.aiTranscript}>
                    "{lastTranscript || "Manual SOS trigger detected."}"
                  </Text>
                </View>

                <Text style={styles.aiSummary}>
                  🧠 {lastAI?.aiSummary || "Analyzing threat level..."}
                </Text>

                <View style={styles.aiFooter}>
                  <Text style={styles.metaLabel}>
                    TYPE: <Text style={styles.metaValue}>{lastAI?.type}</Text>
                  </Text>
                  <View style={styles.divider} />
                  <Text style={styles.metaLabel}>
                    SOURCE:{" "}
                    <Text style={styles.metaValue}>
                      {lastAI?.source?.toUpperCase()}
                    </Text>
                  </Text>
                </View>
              </View>

              {/* 📱 SMS TO 112 STATUS CARD */}
              <View style={styles.smsCard}>
                <View style={styles.smsHeader}>
                  <MessageSquare
                    color={
                      smsStatus === "sent" ? "#4ADE80" :
                      smsStatus === "sending" ? "#F59E0B" :
                      smsStatus === "failed" ? "#FF3B30" : "#4ADE80"
                    }
                    size={16}
                  />
                  <Text style={styles.smsTitle}>EMERGENCY SMS TO 112</Text>
                  <View
                    style={[
                      styles.smsBadge,
                      {
                        backgroundColor:
                          smsStatus === "sent" ? "rgba(74, 222, 128, 0.2)" :
                          smsStatus === "sending" ? "rgba(245, 158, 11, 0.2)" :
                          smsStatus === "failed" ? "rgba(255, 59, 48, 0.2)" :
                          smsStatus === "opened" ? "rgba(74, 222, 128, 0.15)" :
                          "rgba(102, 102, 102, 0.2)",
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.smsBadgeText,
                        {
                          color:
                            smsStatus === "sent" ? "#4ADE80" :
                            smsStatus === "sending" ? "#F59E0B" :
                            smsStatus === "failed" ? "#FF3B30" :
                            smsStatus === "opened" ? "#4ADE80" : "#666",
                        },
                      ]}
                    >
                      {smsStatus === "sent" ? "SENT ✓" :
                       smsStatus === "sending" ? "SENDING..." :
                       smsStatus === "opened" ? "READY" :
                       smsStatus === "failed" ? "FAILED" : "PENDING"}
                    </Text>
                  </View>
                </View>

                {smsStatus === "sending" && (
                  <View style={styles.smsLoadingRow}>
                    <ActivityIndicator color="#F59E0B" size="small" />
                    <Text style={styles.smsLoadingText}>Getting GPS & sending SMS...</Text>
                  </View>
                )}

                {(smsStatus === "sent" || smsStatus === "opened") && (
                  <View>
                    {gpsCoords && (
                      <View style={styles.gpsRow}>
                        <MapPin color="#4ADE80" size={14} />
                        <Text style={styles.gpsText}>
                          GPS: {gpsCoords.lat.toFixed(4)}, {gpsCoords.lng.toFixed(4)}
                        </Text>
                      </View>
                    )}
                    <Text style={styles.smsConfirmText}>
                      {smsMessage}
                    </Text>
                  </View>
                )}

                {smsStatus === "failed" && (
                  <TouchableOpacity style={styles.retryBtn} onPress={retrySMS}>
                    <Send color="#FF3B30" size={14} />
                    <Text style={styles.retryText}>Retry SMS to 112</Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* DISPATCH CARD */}
              <View style={styles.glassCard}>
                <Text style={styles.cardLabel}>ASSIGNED RESPONDER</Text>
                <View style={styles.responderRow}>
                  <View style={styles.avatarBox}>
                    <User color="#fff" size={24} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.staffName}>
                      {myIncident?.assignedName || "Dispatching Unit..."}
                    </Text>
                    <View style={styles.etaRow}>
                      <Clock size={14} color="#4ADE80" />
                      <Text style={styles.etaText}>
                        {" "}
                        {myIncident?.eta || "Calculating..."}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity style={styles.callCircle}>
                    <PhoneCall size={20} color="#4ADE80" fill="#4ADE80" />
                  </TouchableOpacity>
                </View>
              </View>

              <TouchableOpacity
                style={styles.safeBtn}
                onPress={markSafe}
                activeOpacity={0.7}
              >
                <CheckCircle2 color="#4ADE80" size={20} />
                <Text style={styles.safeText}>I AM NOW SAFE</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#050505" },
  safeArea: { flex: 1, paddingHorizontal: 25 },

  // Header
  header: {
    marginTop: 20,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    width: "100%",
  },
  headerSub: {
    color: "#666",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.5,
  },
  title: { color: "#fff", fontSize: 28, fontWeight: "900", marginTop: 4 },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: "#111",
  },
  dot: { width: 6, height: 6, borderRadius: 3, marginRight: 8 },
  statusText: { fontWeight: "900", fontSize: 10, letterSpacing: 0.5 },

  // Content Containers
  mainContent: { flex: 1, justifyContent: "center" },
  centerBox: { alignItems: "center" },
  activeContainer: { width: "100%" },

  // SOS Button
  sosContainer: {
    width: width * 0.8,
    height: width * 0.8,
    justifyContent: "center",
    alignItems: "center",
  },
  sosHalo: {
    position: "absolute",
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 2,
    borderColor: "#D90429",
  },
  sos: {
    backgroundColor: "#D90429",
    width: 180,
    height: 180,
    borderRadius: 90,
    justifyContent: "center",
    alignItems: "center",
    elevation: 20,
    shadowColor: "#D90429",
    shadowOpacity: 0.8,
    shadowRadius: 25,
    shadowOffset: { width: 0, height: 0 },
  },
  sosHolding: { backgroundColor: "#FF3B30" },
  sosText: {
    color: "#fff",
    marginTop: 10,
    fontWeight: "900",
    fontSize: 20,
    letterSpacing: 1,
  },

  instructionContainer: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 40,
  },
  instruction: {
    color: "#444",
    fontSize: 13,
    fontWeight: "700",
    marginLeft: 8,
  },

  // Active Emergency Styles
  alertHeader: {
    color: "#D90429",
    fontSize: 36,
    fontWeight: "900",
    letterSpacing: -1,
  },
  alertSub: {
    color: "#666",
    fontSize: 16,
    marginTop: 4,
    fontWeight: "500",
    marginBottom: 25,
  },

  // AI Box (Glassmorphism)
  aiBox: {
    backgroundColor: "rgba(74, 222, 128, 0.05)",
    padding: 20,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.2)",
    marginBottom: 15,
  },
  aiHeader: { flexDirection: "row", alignItems: "center", marginBottom: 15 },
  aiTitle: {
    color: "#4ADE80",
    fontWeight: "900",
    fontSize: 11,
    letterSpacing: 1.2,
    marginLeft: 8,
    flex: 1,
  },
  priorityTag: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  priorityText: { color: "#fff", fontSize: 10, fontWeight: "900" },

  transcriptContainer: { marginBottom: 12 },
  transcriptLabel: {
    color: "#444",
    fontSize: 9,
    fontWeight: "900",
    marginBottom: 4,
  },
  aiTranscript: {
    color: "#888",
    fontStyle: "italic",
    fontSize: 14,
    lineHeight: 20,
  },
  aiSummary: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 15,
  },

  aiFooter: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.05)",
    paddingTop: 12,
  },
  metaLabel: { color: "#444", fontSize: 10, fontWeight: "800" },
  metaValue: { color: "#888" },
  divider: {
    width: 1,
    height: 10,
    backgroundColor: "#333",
    marginHorizontal: 15,
  },

  // Glass Cards
  glassCard: {
    backgroundColor: "#0D0D0D",
    padding: 20,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "#1A1A1A",
    marginBottom: 30,
  },
  cardLabel: {
    color: "#444",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.2,
    marginBottom: 15,
  },
  responderRow: { flexDirection: "row", alignItems: "center" },
  avatarBox: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: "#1A1A1A",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 15,
    borderWidth: 1,
    borderColor: "#222",
  },
  staffName: { color: "#fff", fontSize: 18, fontWeight: "700" },
  etaRow: { flexDirection: "row", alignItems: "center", marginTop: 4 },
  etaText: { color: "#4ADE80", fontSize: 13, fontWeight: "700" },
  callCircle: {
    width: 44,
    height: 44,
    backgroundColor: "rgba(74, 222, 128, 0.1)",
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
  },

  // SMS Card
  smsCard: {
    backgroundColor: "rgba(74, 222, 128, 0.03)",
    padding: 18,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.15)",
    marginBottom: 15,
  },
  smsHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  smsTitle: {
    color: "#4ADE80",
    fontWeight: "900",
    fontSize: 11,
    letterSpacing: 1.2,
    marginLeft: 8,
    flex: 1,
  },
  smsBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  smsBadgeText: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.5,
  },
  smsLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 4,
  },
  smsLoadingText: {
    color: "#F59E0B",
    fontSize: 13,
    fontWeight: "600",
    marginLeft: 10,
  },
  gpsRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 6,
  },
  gpsText: {
    color: "#4ADE80",
    fontSize: 12,
    fontWeight: "700",
    marginLeft: 6,
    fontVariant: ["tabular-nums"],
  },
  smsConfirmText: {
    color: "#888",
    fontSize: 13,
    fontWeight: "600",
    marginTop: 4,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    marginTop: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(255, 59, 48, 0.3)",
    backgroundColor: "rgba(255, 59, 48, 0.05)",
  },
  retryText: {
    color: "#FF3B30",
    fontWeight: "800",
    fontSize: 13,
    marginLeft: 8,
  },

  // Final Action
  safeBtn: {
    width: "100%",
    height: 65,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: "#4ADE80",
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
  },
  safeText: {
    color: "#4ADE80",
    fontWeight: "900",
    fontSize: 16,
    marginLeft: 10,
    letterSpacing: 1,
  },
});
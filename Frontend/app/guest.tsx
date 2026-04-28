import AsyncStorage from "@react-native-async-storage/async-storage";
import { Audio } from "expo-av";
import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  where,
} from "firebase/firestore";

import { classifyEmergency } from "../services/fallback/emergencyAI";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  Easing,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import {
  BrainCircuit,
  CheckCircle2,
  MapPin,
  MessageSquare,
  Mic,
  PhoneCall,
  ShieldAlert,
  User,
} from "lucide-react-native";

import { sendEmergencySMS } from "../services/emergencySMS";
import { db } from "../services/firebase";
import {
  IncidentWithId,
  assignIncidentToBestPersonnel,
  resolveIncidentAndReleasePersonnel,
} from "../services/personnel";

const { width } = Dimensions.get("window");
const BACKEND_URL = "https://rapid-crisis-response-backend.onrender.com";
const GEMINI_API_KEY = "AIzaSyA3Rb1lJOOeTkdwnxvilQgeUArLEBPm-9Q";

const VALID_EMERGENCY_TYPES = ["FIRE", "MEDICAL", "SECURITY", "PANIC", "OTHER"] as const;
const VALID_PRIORITIES = ["HIGH", "MEDIUM", "LOW"] as const;

const GEMINI_SYSTEM_PROMPT = `You are an intelligent emergency response AI system.

Analyze the emergency transcript and return only valid JSON.

Classify the incident into one of:
FIRE, MEDICAL, SECURITY, PANIC, OTHER

Set priority as one of:
HIGH, MEDIUM, LOW

Requirements:
- short_summary: one short actionable summary
- detailed_summary: a fuller explanation with the situation and location if present
- responder_instructions: array of 2 to 5 short imperative steps for emergency staff
- victim_instructions: array of 2 to 5 short imperative steps for the user/victim
- confidence: number from 0 to 1

Return ONLY this JSON shape:
{
  "type": "FIRE",
  "priority": "HIGH",
  "short_summary": "Smoke and flames reported near Room 204.",
  "detailed_summary": "Caller reports visible smoke and flames near Room 204 with evacuation urgency.",
  "responder_instructions": ["Take fire suppression kit to Room 204.", "Check hallway for smoke spread."],
  "victim_instructions": ["Leave the room immediately.", "Stay low and move to the nearest exit."],
  "confidence": 0.92
}`;

type EmergencyType = typeof VALID_EMERGENCY_TYPES[number];
type EmergencyPriority = typeof VALID_PRIORITIES[number];

type EmergencyAnalysis = {
  type: EmergencyType;
  priority: EmergencyPriority;
  shortSummary: string;
  detailedSummary: string;
  responderInstructions: string[];
  victimInstructions: string[];
  aiSummary: string;
  keywords: string[];
  confidence: number;
  source: "gemini" | "fallback";
};

type GuestUser = {
  guestId: string;
  name: string;
  room: string;
  phone: string;
};

type WarningBroadcastState = {
  id: string;
  message: string;
};

type EvacuationBroadcastState = {
  id: string;
  message: string;
  active: boolean;
};

let geminiBlockedUntil = 0;

function normalizeInstructionArray(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) {
    return fallback;
  }

  const cleaned = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim());

  return cleaned.length > 0 ? cleaned : fallback;
}

function buildResponderInstructions(type: EmergencyType, room?: string) {
  const roomLabel = room ? `Room ${room}` : "the incident area";

  switch (type) {
    case "FIRE":
      return [
        `Move to ${roomLabel} with fire suppression gear.`,
        "Check for smoke spread and isolate the hazard zone.",
        "Coordinate evacuation before re-entry if flames are visible.",
      ];
    case "MEDICAL":
      return [
        `Reach ${roomLabel} with the medical kit and PPE.`,
        "Assess airway, bleeding, and consciousness immediately.",
        "Escalate for ambulance transfer if the patient is unstable.",
      ];
    case "SECURITY":
      return [
        `Approach ${roomLabel} with security backup.`,
        "Secure the area and separate bystanders from the threat.",
        "Update command immediately if the threat is active or armed.",
      ];
    case "PANIC":
      return [
        `Reach ${roomLabel} and verify the source of distress.`,
        "Calm the caller and scan for hidden fire, medical, or security risk.",
        "Escalate the incident type if a concrete hazard is confirmed.",
      ];
    default:
      return [
        `Proceed to ${roomLabel} and confirm the situation.`,
        "Stabilize the scene and keep the guest informed.",
        "Request specialist support if the risk is beyond general response.",
      ];
  }
}

function buildVictimInstructions(type: EmergencyType) {
  switch (type) {
    case "FIRE":
      return [
        "Leave the area immediately using the nearest safe exit.",
        "Stay low if there is smoke and avoid elevators.",
        "Wait in a safe open area until responders reach you.",
      ];
    case "MEDICAL":
      return [
        "Sit or lie down in a safe position if possible.",
        "Apply pressure to bleeding and keep breathing steady.",
        "Stay on the line and unlock access for responders if you can.",
      ];
    case "SECURITY":
      return [
        "Move away from the threat and lock the door if sheltering.",
        "Keep silent and avoid confronting the attacker.",
        "Share your exact room or hiding spot only with responders.",
      ];
    case "PANIC":
      return [
        "Take slow breaths and move away from immediate danger.",
        "Stay in place unless a responder tells you to relocate.",
        "Keep your phone available for instructions and updates.",
      ];
    default:
      return [
        "Stay calm and move to a safe nearby location.",
        "Keep your phone available for updates from responders.",
        "Avoid crowds or hazards until staff arrive.",
      ];
  }
}

function safeParseGeminiJson(rawText: string) {
  const cleaned = rawText.replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");

  if (start === -1 || end === -1 || end < start) {
    throw new Error("Gemini did not return valid JSON");
  }

  return JSON.parse(cleaned.slice(start, end + 1));
}

function buildFallbackAnalysis(transcript: string, room?: string): EmergencyAnalysis {
  const fallback = classifyEmergency(transcript);
  const shortSummary = fallback.summary || "Emergency reported";
  const detailedSummary = fallback.location
    ? `${shortSummary}. Reported location: ${fallback.location}.`
    : shortSummary;
  const emergencyType = VALID_EMERGENCY_TYPES.includes(fallback.type as EmergencyType)
    ? (fallback.type as EmergencyType)
    : "OTHER";
  const emergencyPriority = VALID_PRIORITIES.includes(fallback.priority as EmergencyPriority)
    ? (fallback.priority as EmergencyPriority)
    : "LOW";

  return {
    type: emergencyType,
    priority: emergencyPriority,
    shortSummary,
    detailedSummary,
    responderInstructions: buildResponderInstructions(emergencyType, room),
    victimInstructions: buildVictimInstructions(emergencyType),
    aiSummary: shortSummary,
    keywords: fallback.keywords || [],
    confidence: fallback.confidence ?? 0,
    source: "fallback",
  };
}

function normalizeGeminiAnalysis(payload: unknown, transcript: string, room?: string): EmergencyAnalysis {
  const fallback = buildFallbackAnalysis(transcript, room);

  if (!payload || typeof payload !== "object") {
    return fallback;
  }

  const data = payload as Record<string, unknown>;
  const nextType =
    typeof data.type === "string" && VALID_EMERGENCY_TYPES.includes(data.type.trim().toUpperCase() as EmergencyType)
      ? (data.type.trim().toUpperCase() as EmergencyType)
      : fallback.type;
  const nextPriority =
    typeof data.priority === "string" &&
    VALID_PRIORITIES.includes(data.priority.trim().toUpperCase() as EmergencyPriority)
      ? (data.priority.trim().toUpperCase() as EmergencyPriority)
      : fallback.priority;
  const shortSummary =
    typeof data.short_summary === "string" && data.short_summary.trim().length > 0
      ? data.short_summary.trim()
      : fallback.shortSummary;
  const detailedSummary =
    typeof data.detailed_summary === "string" && data.detailed_summary.trim().length > 0
      ? data.detailed_summary.trim()
      : shortSummary;
  const numericConfidence = Number(data.confidence);
  const confidence = Number.isFinite(numericConfidence)
    ? Math.max(0, Math.min(1, numericConfidence))
    : fallback.confidence;

  return {
    type: nextType,
    priority: nextPriority,
    shortSummary,
    detailedSummary,
    responderInstructions: normalizeInstructionArray(
      data.responder_instructions,
      buildResponderInstructions(nextType, room),
    ),
    victimInstructions: normalizeInstructionArray(
      data.victim_instructions,
      buildVictimInstructions(nextType),
    ),
    aiSummary: shortSummary,
    keywords: fallback.keywords,
    confidence,
    source: "gemini",
  };
}

function getPriorityColor(priority?: string) {
  if (priority === "HIGH") {
    return "#FF5C5C";
  }

  if (priority === "MEDIUM") {
    return "#FFB347";
  }

  return "#4ADE80";
}

export default function Guest() {
  const [user, setUser] = useState<GuestUser | null>(null);
  const [sosActive, setSosActive] = useState(false);
  const [recording, setRecording] = useState<Audio.Recording | null>(null);
  const [isHolding, setIsHolding] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [myIncident, setMyIncident] = useState<IncidentWithId | null>(null);
  const [lastTranscript, setLastTranscript] = useState("");
  const [lastAI, setLastAI] = useState<EmergencyAnalysis | null>(null);
  const [smsStatus, setSmsStatus] = useState<"idle" | "sending" | "sent" | "opened" | "failed">("idle");
  const [smsMessage, setSmsMessage] = useState("");
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [warningBroadcast, setWarningBroadcast] = useState<WarningBroadcastState | null>(null);
  const [evacuationBroadcast, setEvacuationBroadcast] = useState<EvacuationBroadcastState | null>(null);
  const [marqueeWidth, setMarqueeWidth] = useState(0);
  const [marqueeTextWidth, setMarqueeTextWidth] = useState(0);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const holdScale = useRef(new Animated.Value(1)).current;
  const marqueeAnim = useRef(new Animated.Value(width)).current;
  const evacuationPulse = useRef(new Animated.Value(1)).current;
  const lastBroadcastIdRef = useRef<string | null>(null);
  const marqueeMessage =
    warningBroadcast?.message?.trim() || "Emergency warning. Stay alert and await instructions.";
  const marqueeText = ` ${marqueeMessage}   |   ${marqueeMessage}   |   ${marqueeMessage} `;
  const isEvacuationMode = evacuationBroadcast?.active === true;
  const showWarningMarquee = Boolean(warningBroadcast) && !isEvacuationMode;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.18,
          duration: 950,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 950,
          useNativeDriver: true,
        }),
      ]),
    );

    animation.start();

    return () => {
      animation.stop();
    };
  }, [pulseAnim]);

  useEffect(() => {
    if (!showWarningMarquee || marqueeWidth <= 0 || marqueeTextWidth <= 0) {
      marqueeAnim.stopAnimation();
      marqueeAnim.setValue(width);
      return;
    }

    const distance = marqueeWidth + marqueeTextWidth + 40;
    marqueeAnim.setValue(marqueeWidth);

    const animation = Animated.loop(
      Animated.timing(marqueeAnim, {
        toValue: -marqueeTextWidth - 40,
        duration: Math.max(7000, distance * 14),
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );

    animation.start();

    return () => {
      animation.stop();
    };
  }, [marqueeAnim, marqueeTextWidth, marqueeWidth, showWarningMarquee, warningBroadcast?.id]);

  useEffect(() => {
    if (!isEvacuationMode) {
      evacuationPulse.stopAnimation();
      evacuationPulse.setValue(1);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(evacuationPulse, {
          toValue: 1.08,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(evacuationPulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );

    animation.start();

    return () => {
      animation.stop();
    };
  }, [evacuationPulse, isEvacuationMode]);

  useEffect(() => {
    let incidentUnsubscribe: (() => void) | null = null;
    let broadcastUnsubscribe: (() => void) | null = null;
    let mounted = true;

    const init = async () => {
      const storedUser = await AsyncStorage.getItem("user");
      if (!mounted) {
        return;
      }

      if (storedUser) {
        const parsedUser = JSON.parse(storedUser) as GuestUser;
        setUser(parsedUser);

        const incidentQuery = query(
          collection(db, "incidents"),
          where("guestId", "==", parsedUser.guestId),
          where("status", "==", "ACTIVE"),
        );

        incidentUnsubscribe = onSnapshot(incidentQuery, (snapshot) => {
          if (snapshot.empty) {
            setMyIncident(null);
            setSosActive(false);
            return;
          }

          const documentSnapshot = snapshot.docs[0];
          const incident = {
            id: documentSnapshot.id,
            ...(documentSnapshot.data() as Omit<IncidentWithId, "id">),
          };

          setMyIncident(incident);
          setLastTranscript(incident.transcript || "");
          setLastAI({
            type: incident.type,
            priority: incident.priority,
            shortSummary: incident.shortSummary || incident.aiSummary,
            detailedSummary: incident.detailedSummary || incident.aiSummary,
            responderInstructions: normalizeInstructionArray(
              incident.responderInstructions,
              buildResponderInstructions(incident.type, incident.room),
            ),
            victimInstructions: normalizeInstructionArray(
              incident.victimInstructions,
              buildVictimInstructions(incident.type),
            ),
            aiSummary: incident.aiSummary || incident.shortSummary,
            keywords: incident.keywords || [],
            confidence: incident.confidence ?? 0,
            source: incident.source || "fallback",
          });
          setSosActive(true);
        });
      }

      const broadcastQuery = query(
        collection(db, "broadcast"),
        orderBy("createdAt", "desc"),
        limit(12),
      );

      broadcastUnsubscribe = onSnapshot(broadcastQuery, (snapshot) => {
        if (snapshot.empty) {
          setWarningBroadcast(null);
          setEvacuationBroadcast(null);
          return;
        }

        const latestBroadcast = snapshot.docs[0];
        const docs = snapshot.docs.map((documentSnapshot) => ({
          id: documentSnapshot.id,
          ...(documentSnapshot.data() as { type?: string; message?: string; active?: boolean }),
        }));
        const data = latestBroadcast.data() as { type?: string; message?: string; active?: boolean };
        const normalizedType = (data.type ?? "").toUpperCase();
        const latestWarning = docs.find((entry) => (entry.type ?? "").toUpperCase() === "WARNING");
        const latestEvacuation = docs.find((entry) => (entry.type ?? "").toUpperCase() === "EVACUATE");

        setWarningBroadcast(
          latestWarning
            ? {
                id: latestWarning.id,
                message:
                  latestWarning.message?.trim() ||
                  "Emergency warning. Stay alert and await instructions.",
              }
            : null,
        );
        setEvacuationBroadcast(
          latestEvacuation
            ? {
                id: latestEvacuation.id,
                message: latestEvacuation.message?.trim() || "EVACUATE IMMEDIATELY",
                active: latestEvacuation.active !== false,
              }
            : null,
        );

        if (!lastBroadcastIdRef.current) {
          lastBroadcastIdRef.current = latestBroadcast.id;
          return;
        }

        if (lastBroadcastIdRef.current === latestBroadcast.id) {
          return;
        }

        lastBroadcastIdRef.current = latestBroadcast.id;

        if (normalizedType === "EVACUATE") {
          Alert.alert(
            "Emergency Broadcast",
            data.active === false ? "Evacuation cleared." : "\uD83D\uDEA8 EVACUATE IMMEDIATELY",
          );
        } else {
          Alert.alert("Emergency Broadcast", data.message || "Emergency warning received.");
        }
      });
    };

    void init();

    return () => {
      mounted = false;
      incidentUnsubscribe?.();
      broadcastUnsubscribe?.();
    };
  }, []);

  const startRecording = async () => {
    if (recording) {
      return;
    }

    const permission = await Audio.requestPermissionsAsync();
    if (!permission.granted) {
      Alert.alert("Microphone access needed", "Allow microphone access to record your emergency message.");
      return;
    }

    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
    });

    const response = await Audio.Recording.createAsync(Audio.RecordingOptionsPresets.HIGH_QUALITY);
    setRecording(response.recording);
  };

  const stopRecording = async () => {
    if (!recording) {
      return null;
    }

    try {
      await recording.stopAndUnloadAsync();
      return recording.getURI();
    } catch (error) {
      console.log("Stop recording error:", error);
      return null;
    } finally {
      setRecording(null);
    }
  };

  const callGemini = async (text: string, retry = 0): Promise<EmergencyAnalysis> => {
    const transcript = text || "";

    if (Date.now() < geminiBlockedUntil) {
      return buildFallbackAnalysis(transcript, user?.room);
    }

    const models = ["gemini-2.5-flash", "gemini-2.0-flash"];
    const model = models[retry] || models[0];

    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system_instruction: {
              parts: [{ text: GEMINI_SYSTEM_PROMPT }],
            },
            contents: [
              {
                parts: [{ text: `Transcript: ${transcript}` }],
              },
            ],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
            },
          }),
        },
      );

      const data = await response.json();

      if (!response.ok || data.error) {
        if (data?.error?.code === 429) {
          geminiBlockedUntil = Date.now() + 20000;
        }

        if (retry < 1) {
          return callGemini(transcript, retry + 1);
        }

        throw new Error(data?.error?.message || `Gemini request failed with status ${response.status}`);
      }

      const output = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!output || typeof output !== "string") {
        throw new Error("Gemini returned empty content");
      }

      return normalizeGeminiAnalysis(safeParseGeminiJson(output), transcript, user?.room);
    } catch (error) {
      console.log("Gemini failed, using fallback:", error);
      return buildFallbackAnalysis(transcript, user?.room);
    }
  };

  const triggerSOS = async () => {
    if (!user?.guestId || sosActive || isProcessing) {
      return;
    }

    setIsProcessing(true);
    setSosActive(true);

    let incidentCreated = false;

    try {
      const uri = await stopRecording();
      let transcript = "Manual trigger";

      if (uri) {
        try {
          const formData = new FormData();
          formData.append("audio", {
            uri,
            name: "recording.wav",
            type: "audio/wav",
          } as unknown as Blob);

          const response = await fetch(`${BACKEND_URL}/transcribe`, {
            method: "POST",
            body: formData,
          });
          const data = await response.json();

          if (!response.ok) {
            throw new Error(data?.error || "Transcription request failed");
          }

          transcript = data?.normalized || data?.transcript || transcript;
        } catch (error) {
          console.log("Transcription error:", error);
          Alert.alert("Transcription issue", "Continuing with a manual emergency trigger.");
        }
      }

      setLastTranscript(transcript);
      const aiResult = await callGemini(transcript);
      setLastAI(aiResult);

      const incidentRef = await addDoc(collection(db, "incidents"), {
        guestId: user.guestId,
        name: user.name,
        room: user.room,
        phone: user.phone,
        transcript,
        aiSummary: aiResult.aiSummary,
        shortSummary: aiResult.shortSummary,
        detailedSummary: aiResult.detailedSummary,
        responderInstructions: aiResult.responderInstructions,
        victimInstructions: aiResult.victimInstructions,
        type: aiResult.type,
        priority: aiResult.priority,
        keywords: aiResult.keywords,
        confidence: aiResult.confidence,
        source: aiResult.source,
        status: "ACTIVE",
        timestamp: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      incidentCreated = true;
      await assignIncidentToBestPersonnel(incidentRef.id, aiResult.type);

      setSmsStatus("sending");

      try {
        const smsResult = await sendEmergencySMS({
          userName: user.name || "Guest",
          room: user.room || "Unknown",
          transcript,
          aiType: aiResult.type,
          aiPriority: aiResult.priority,
          shortSummary: aiResult.shortSummary,
        });

        if (smsResult.location) {
          setGpsCoords(smsResult.location);
        }

        if (smsResult.smsSent) {
          setSmsStatus("sent");
          setSmsMessage("Emergency SMS sent to 112.");
        } else if (smsResult.success) {
          setSmsStatus("opened");
          setSmsMessage("SMS draft opened. Tap send to alert 112.");
        } else {
          setSmsStatus("failed");
          setSmsMessage(smsResult.message);
        }
      } catch (error) {
        console.log("SMS error:", error);
        setSmsStatus("failed");
        setSmsMessage("Could not send SMS.");
      }
    } catch (error) {
      console.log("SOS error:", error);
      Alert.alert("Emergency trigger failed", "Please try again.");

      if (!incidentCreated) {
        setSosActive(false);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleHoldStart = async () => {
    if (recording || sosActive || isProcessing) {
      return;
    }

    setIsHolding(true);
    Animated.spring(holdScale, { toValue: 0.92, useNativeDriver: true }).start();
    await startRecording();
  };

  const handleHoldEnd = async () => {
    if (!isHolding) {
      return;
    }

    setIsHolding(false);
    Animated.spring(holdScale, { toValue: 1, useNativeDriver: true }).start();
    await triggerSOS();
  };

  const markSafe = async () => {
    if (!myIncident?.id) {
      return;
    }

    try {
      await resolveIncidentAndReleasePersonnel(myIncident.id);
      setSmsStatus("idle");
      setSmsMessage("");
      setGpsCoords(null);
    } catch (error) {
      console.log("Mark safe error:", error);
      Alert.alert("Update failed", "Could not resolve your emergency.");
    }
  };

  const retrySMS = async () => {
    if (!user || !lastAI || !lastTranscript) {
      return;
    }

    setSmsStatus("sending");

    try {
      const smsResult = await sendEmergencySMS({
        userName: user.name || "Guest",
        room: user.room || "Unknown",
        transcript: lastTranscript,
        aiType: lastAI.type,
        aiPriority: lastAI.priority,
        shortSummary: lastAI.shortSummary,
      });

      if (smsResult.location) {
        setGpsCoords(smsResult.location);
      }

      if (smsResult.smsSent) {
        setSmsStatus("sent");
        setSmsMessage("Emergency SMS sent to 112.");
      } else if (smsResult.success) {
        setSmsStatus("opened");
        setSmsMessage("SMS draft opened. Tap send to alert 112.");
      } else {
        setSmsStatus("failed");
        setSmsMessage(smsResult.message);
      }
    } catch (error) {
      console.log("Retry SMS error:", error);
      setSmsStatus("failed");
      setSmsMessage("Could not send SMS.");
    }
  };

  return (
    <View style={[styles.container, isEvacuationMode && styles.containerEvacuation]}>
      <StatusBar barStyle="light-content" />

      <SafeAreaView style={[styles.safeArea, isEvacuationMode && styles.safeAreaEvacuation]}>
        {isEvacuationMode ? (
          <View style={styles.evacuationScreen}>
            <Text style={styles.evacuationHeader}>EMERGENCY EVACUATION</Text>
            <Text style={styles.evacuationRoom}>ROOM {user?.room || "---"}</Text>

            <Animated.View
              style={[
                styles.evacuationPulseRing,
                { transform: [{ scale: evacuationPulse }] },
              ]}
            />

            <View style={styles.evacuationCore}>
              <ShieldAlert color="#FFFFFF" size={72} strokeWidth={2.5} />
              <Text style={styles.evacuationSos}>SOS</Text>
              <Text style={styles.evacuationTitle}>EVACUATE NOW</Text>
              <Text style={styles.evacuationMessage}>
                {evacuationBroadcast?.message || "Evacuate immediately"}
              </Text>
            </View>

            <Animated.View style={{ transform: [{ scale: holdScale }], width: "100%" }}>
              <TouchableOpacity
                activeOpacity={1}
                style={[
                  styles.evacuationSosButton,
                  isHolding && styles.evacuationSosButtonHolding,
                  (sosActive || isProcessing) && styles.evacuationSosButtonDisabled,
                ]}
                disabled={sosActive || isProcessing}
                onPressIn={() => void handleHoldStart()}
                onPressOut={() => void handleHoldEnd()}
              >
                {isHolding ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <ShieldAlert color="#FFFFFF" size={24} strokeWidth={2.4} />
                )}
                <Text style={styles.evacuationSosButtonText}>
                  {sosActive ? "SOS ACTIVE" : isHolding ? "LISTENING" : "HOLD SOS TO REPORT DIRECT EMERGENCY"}
                </Text>
              </TouchableOpacity>
            </Animated.View>

            <Text style={styles.evacuationSosHint}>
              {sosActive
                ? "Your personal emergency is already active."
                : "If you need direct help while evacuating, the SOS button stays available here."}
            </Text>

            <View style={styles.evacuationInstructions}>
              <Text style={styles.evacuationInstruction}>1. Leave your room immediately.</Text>
              <Text style={styles.evacuationInstruction}>2. Use the nearest safe exit.</Text>
              <Text style={styles.evacuationInstruction}>3. Do not use elevators.</Text>
              <Text style={styles.evacuationInstruction}>4. Move to the designated safe area.</Text>
            </View>
          </View>
        ) : (
          <>
            {showWarningMarquee ? (
              <View
                style={styles.marqueeContainer}
                onLayout={(event) => setMarqueeWidth(event.nativeEvent.layout.width)}
              >
                <Animated.Text
                  style={[
                    styles.marqueeText,
                    { transform: [{ translateX: marqueeAnim }] },
                  ]}
                  numberOfLines={1}
                  onLayout={(event) => setMarqueeTextWidth(event.nativeEvent.layout.width)}
                >
                  {marqueeText}
                </Animated.Text>
              </View>
            ) : null}

            <View style={styles.header}>
              <View>
                <Text style={styles.headerSub}>ROOM {user?.room || "---"}</Text>
                <Text style={styles.title}>{user?.name || "Guest"}</Text>
              </View>
              <View style={[styles.statusBadge, sosActive ? styles.statusBadgeDanger : styles.statusBadgeReady]}>
                <View style={[styles.statusDot, sosActive ? styles.statusDotDanger : styles.statusDotReady]} />
                <Text style={[styles.statusText, sosActive ? styles.statusTextDanger : styles.statusTextReady]}>
                  {sosActive ? "EMERGENCY" : "READY"}
                </Text>
              </View>
            </View>

            {!sosActive ? (
              <View style={styles.centerBox}>
                <View style={styles.sosContainer}>
                  <Animated.View
                    style={[
                      styles.sosHalo,
                      {
                        transform: [{ scale: pulseAnim }],
                        opacity: isHolding ? 0.12 : 0.45,
                      },
                    ]}
                  />

                  <Animated.View style={{ transform: [{ scale: holdScale }] }}>
                    <TouchableOpacity
                      activeOpacity={1}
                      style={[styles.sosButton, isHolding && styles.sosButtonHolding]}
                      disabled={isProcessing}
                      onPressIn={() => void handleHoldStart()}
                      onPressOut={() => void handleHoldEnd()}
                    >
                      {isHolding ? (
                        <ActivityIndicator color="#FFFFFF" size="large" />
                      ) : (
                        <ShieldAlert color="#FFFFFF" size={58} strokeWidth={2.4} />
                      )}
                      <Text style={styles.sosText}>{isHolding ? "LISTENING" : "SOS"}</Text>
                    </TouchableOpacity>
                  </Animated.View>
                </View>

                <View style={styles.instructionRow}>
                  <Mic color="#7E7E7E" size={16} />
                  <Text style={styles.instructionText}>Press and hold to describe the emergency.</Text>
                </View>
              </View>
            ) : (
              <ScrollView contentContainerStyle={styles.activeContent} showsVerticalScrollIndicator={false}>
                <Text style={styles.alertHeader}>HELP IS COMING</Text>
                <Text style={styles.alertSub}>
                  {isProcessing ? "Analyzing your emergency and dispatching responders..." : "Your incident is live in the command center."}
                </Text>

                <View style={styles.analysisCard}>
                  <View style={styles.analysisHeader}>
                    <View style={styles.analysisTitleRow}>
                      <BrainCircuit color="#4ADE80" size={16} />
                      <Text style={styles.analysisTitle}>AI SITUATION ANALYSIS</Text>
                    </View>
                    <View style={[styles.priorityTag, { backgroundColor: getPriorityColor(lastAI?.priority) }]}>
                      <Text style={styles.priorityTagText}>{lastAI?.priority || "LOW"}</Text>
                    </View>
                  </View>

                  <Text style={styles.summaryText}>
                    {lastAI?.aiSummary || "Analyzing emergency details..."}
                  </Text>

                  <Text style={styles.detailText}>
                    {lastAI?.detailedSummary || "We are preparing instructions for you."}
                  </Text>

                  <View style={styles.transcriptBlock}>
                    <Text style={styles.blockLabel}>TRANSCRIPT</Text>
                    <Text style={styles.transcriptText}>
                      {`"${isProcessing ? "Processing..." : lastTranscript || "Manual SOS trigger detected."}"`}
                    </Text>
                  </View>

                  <View style={styles.metaRow}>
                    <Text style={styles.metaText}>Type: {lastAI?.type || "OTHER"}</Text>
                    <Text style={styles.metaText}>Source: {lastAI?.source?.toUpperCase() || "AI"}</Text>
                  </View>
                </View>

                <View style={styles.guidanceCard}>
                  <Text style={styles.guidanceTitle}>Instructions for You</Text>
                  {(lastAI?.victimInstructions || buildVictimInstructions(lastAI?.type || "OTHER")).map((step, index) => (
                    <Text key={`victim-${index}`} style={styles.guidanceItem}>
                      {index + 1}. {step}
                    </Text>
                  ))}
                </View>

                <View style={styles.smsCard}>
                  <View style={styles.smsHeader}>
                    <View style={styles.analysisTitleRow}>
                      <MessageSquare color="#4ADE80" size={16} />
                      <Text style={styles.smsTitle}>EMERGENCY SMS TO 112</Text>
                    </View>
                    <View style={[styles.smsBadge, smsStatus === "failed" ? styles.smsBadgeError : styles.smsBadgeSuccess]}>
                      <Text style={styles.smsBadgeText}>{smsStatus.toUpperCase()}</Text>
                    </View>
                  </View>

                  {smsStatus === "sending" ? (
                    <View style={styles.smsLoadingRow}>
                      <ActivityIndicator color="#FFB347" size="small" />
                      <Text style={styles.smsInfoText}>Getting GPS and preparing the alert...</Text>
                    </View>
                  ) : (
                    <View>
                      {gpsCoords ? (
                        <View style={styles.gpsRow}>
                          <MapPin color="#4ADE80" size={14} />
                          <Text style={styles.gpsText}>
                            GPS: {gpsCoords.lat.toFixed(4)}, {gpsCoords.lng.toFixed(4)}
                          </Text>
                        </View>
                      ) : null}

                      <Text style={styles.smsInfoText}>
                        {smsMessage || "An SMS draft will open so you can alert 112."}
                      </Text>

                      {smsStatus === "failed" ? (
                        <TouchableOpacity style={styles.retryButton} onPress={() => void retrySMS()}>
                          <Text style={styles.retryButtonText}>Retry SMS</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  )}
                </View>

                <View style={styles.dispatchCard}>
                  <Text style={styles.blockLabel}>ASSIGNED RESPONDER</Text>
                  <View style={styles.dispatchRow}>
                    <View style={styles.avatarBox}>
                      <User color="#FFFFFF" size={24} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.responderName}>
                        {myIncident?.assignedName || "Dispatching Unit..."}
                      </Text>
                      <Text style={styles.responderMeta}>
                        {myIncident?.assignedRole || "GENERAL"} | ETA {myIncident?.eta || "Calculating..."}
                      </Text>
                    </View>
                    <View style={styles.callButton}>
                      <PhoneCall size={18} color="#4ADE80" />
                    </View>
                  </View>
                </View>

                <TouchableOpacity style={styles.safeButton} onPress={() => void markSafe()}>
                  <CheckCircle2 color="#4ADE80" size={20} />
                  <Text style={styles.safeButtonText}>I AM NOW SAFE</Text>
                </TouchableOpacity>
              </ScrollView>
            )}
          </>
        )}
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#050505",
  },
  containerEvacuation: {
    backgroundColor: "#8A0013",
  },
  safeArea: {
    flex: 1,
    paddingHorizontal: 24,
  },
  safeAreaEvacuation: {
    paddingHorizontal: 20,
  },
  marqueeContainer: {
    height: 38,
    marginTop: 12,
    marginBottom: 10,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "#FFB347",
    justifyContent: "center",
  },
  marqueeText: {
    position: "absolute",
    color: "#2B1900",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.6,
    paddingHorizontal: 18,
  },
  header: {
    marginTop: 18,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  headerSub: {
    color: "#6A6A6A",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.5,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 30,
    fontWeight: "900",
    marginTop: 4,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  statusBadgeDanger: {
    borderColor: "rgba(217, 4, 41, 0.35)",
    backgroundColor: "rgba(217, 4, 41, 0.08)",
  },
  statusBadgeReady: {
    borderColor: "rgba(74, 222, 128, 0.3)",
    backgroundColor: "rgba(74, 222, 128, 0.08)",
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    marginRight: 8,
  },
  statusDotDanger: {
    backgroundColor: "#D90429",
  },
  statusDotReady: {
    backgroundColor: "#4ADE80",
  },
  statusText: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.9,
  },
  statusTextDanger: {
    color: "#FF6B77",
  },
  statusTextReady: {
    color: "#4ADE80",
  },
  centerBox: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  sosContainer: {
    width: width * 0.82,
    height: width * 0.82,
    justifyContent: "center",
    alignItems: "center",
  },
  sosHalo: {
    position: "absolute",
    width: 228,
    height: 228,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: "#D90429",
  },
  sosButton: {
    width: 184,
    height: 184,
    borderRadius: 999,
    backgroundColor: "#D90429",
    justifyContent: "center",
    alignItems: "center",
    shadowColor: "#D90429",
    shadowOpacity: 0.8,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 0 },
    elevation: 16,
  },
  sosButtonHolding: {
    backgroundColor: "#FF5C5C",
  },
  sosText: {
    color: "#FFFFFF",
    marginTop: 12,
    fontSize: 21,
    fontWeight: "900",
    letterSpacing: 1.1,
  },
  instructionRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 36,
    gap: 8,
  },
  instructionText: {
    color: "#7E7E7E",
    fontSize: 13,
    fontWeight: "700",
  },
  activeContent: {
    paddingTop: 18,
    paddingBottom: 36,
  },
  alertHeader: {
    color: "#FF6B77",
    fontSize: 34,
    fontWeight: "900",
    letterSpacing: -0.8,
  },
  alertSub: {
    color: "#8A8A8A",
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
    marginBottom: 22,
  },
  analysisCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.16)",
    padding: 20,
    marginBottom: 14,
  },
  analysisHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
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
    letterSpacing: 1.1,
  },
  priorityTag: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  priorityTagText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  summaryText: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
    lineHeight: 24,
    marginTop: 16,
  },
  detailText: {
    color: "#B4B4B4",
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 21,
    marginTop: 10,
  },
  transcriptBlock: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.06)",
  },
  blockLabel: {
    color: "#6E6E6E",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.4,
    marginBottom: 8,
  },
  transcriptText: {
    color: "#A1A1A1",
    fontSize: 14,
    lineHeight: 21,
    fontStyle: "italic",
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 16,
    gap: 12,
  },
  metaText: {
    color: "#7A7A7A",
    fontSize: 12,
    fontWeight: "700",
  },
  guidanceCard: {
    backgroundColor: "rgba(74, 222, 128, 0.05)",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.16)",
    padding: 18,
    marginBottom: 14,
  },
  guidanceTitle: {
    color: "#4ADE80",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 1,
    marginBottom: 10,
  },
  guidanceItem: {
    color: "#F0FBF4",
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 8,
  },
  smsCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "rgba(74, 222, 128, 0.12)",
    padding: 18,
    marginBottom: 14,
  },
  smsHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12,
  },
  smsTitle: {
    color: "#4ADE80",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.1,
  },
  smsBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  smsBadgeSuccess: {
    backgroundColor: "rgba(74, 222, 128, 0.15)",
  },
  smsBadgeError: {
    backgroundColor: "rgba(255, 92, 92, 0.18)",
  },
  smsBadgeText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  smsLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 14,
  },
  smsInfoText: {
    color: "#B4B4B4",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 14,
  },
  gpsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 14,
  },
  gpsText: {
    color: "#4ADE80",
    fontSize: 12,
    fontWeight: "700",
  },
  retryButton: {
    marginTop: 14,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255, 92, 92, 0.28)",
    alignItems: "center",
  },
  retryButtonText: {
    color: "#FF5C5C",
    fontSize: 13,
    fontWeight: "900",
  },
  dispatchCard: {
    backgroundColor: "#0D0D0D",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "#1E1E1E",
    padding: 18,
    marginBottom: 18,
  },
  dispatchRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatarBox: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: "#191919",
    justifyContent: "center",
    alignItems: "center",
    marginRight: 14,
  },
  responderName: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
  },
  responderMeta: {
    color: "#4ADE80",
    fontSize: 13,
    fontWeight: "700",
    marginTop: 4,
  },
  callButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: "rgba(74, 222, 128, 0.08)",
    justifyContent: "center",
    alignItems: "center",
  },
  safeButton: {
    height: 62,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: "#4ADE80",
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  safeButtonText: {
    color: "#4ADE80",
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 1,
  },
  evacuationScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 30,
  },
  evacuationHeader: {
    color: "#FFD5DB",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 2,
    marginBottom: 8,
  },
  evacuationRoom: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
    marginBottom: 26,
  },
  evacuationPulseRing: {
    position: "absolute",
    width: 280,
    height: 280,
    borderRadius: 999,
    borderWidth: 3,
    borderColor: "rgba(255,255,255,0.22)",
    top: "26%",
  },
  evacuationCore: {
    width: "100%",
    borderRadius: 34,
    backgroundColor: "#C1122F",
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 24,
    paddingVertical: 34,
    alignItems: "center",
    shadowColor: "#4A000A",
    shadowOpacity: 0.45,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
  },
  evacuationSos: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: 2.8,
    marginTop: 16,
  },
  evacuationTitle: {
    color: "#FFFFFF",
    fontSize: 40,
    fontWeight: "900",
    letterSpacing: -1,
    marginTop: 8,
  },
  evacuationMessage: {
    color: "#FFE7EB",
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
    lineHeight: 24,
    marginTop: 12,
  },
  evacuationInstructions: {
    width: "100%",
    marginTop: 22,
    borderRadius: 24,
    backgroundColor: "rgba(96, 0, 14, 0.42)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    padding: 20,
  },
  evacuationSosButton: {
    width: "100%",
    minHeight: 62,
    marginTop: 20,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.24)",
    backgroundColor: "rgba(255,255,255,0.12)",
    paddingHorizontal: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  evacuationSosButtonHolding: {
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  evacuationSosButtonDisabled: {
    opacity: 0.7,
  },
  evacuationSosButtonText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.4,
    textAlign: "center",
  },
  evacuationSosHint: {
    color: "#FFE7EB",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
    lineHeight: 19,
    marginTop: 10,
  },
  evacuationInstruction: {
    color: "#FFF4F6",
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
    marginBottom: 8,
  },
});

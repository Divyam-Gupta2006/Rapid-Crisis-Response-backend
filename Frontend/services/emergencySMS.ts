// emergencySMS.ts
// Reverted to standard expo-sms approach
// Opens the system SMS composer with pre-filled message
// User must tap "Send" once. 100% Free and works in Expo Go.

import * as SMS from "expo-sms";
import * as Location from "expo-location";

export interface EmergencyContext {
  userName: string;
  room: string;
  transcript: string;
  aiType: string;
  aiPriority: string;
  shortSummary: string;
}

export interface SMSResult {
  success: boolean;
  smsSent: boolean;
  message: string;
  location: { lat: number; lng: number } | null;
  formattedSMS: string;
}

const EMERGENCY_NUMBER = "8303794584";

export async function getEmergencyLocation(): Promise<{ lat: number; lng: number } | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") return null;

    const location = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    });

    return {
      lat: location.coords.latitude,
      lng: location.coords.longitude,
    };
  } catch (e) {
    console.log("📍 Location error:", e);
    return null;
  }
}

function buildSmsBody(
  context: EmergencyContext,
  coords: { lat: number; lng: number } | null
): string {
  const lines: string[] = [];

  lines.push(`🚨 EMERGENCY ALERT - ${context.aiType}`);
  lines.push(`Priority: ${context.aiPriority}`);
  lines.push(`Situation: ${context.shortSummary}`);
  lines.push(`Name: ${context.userName}`);
  lines.push(`Location: Room ${context.room}`);

  if (coords) {
    lines.push(`GPS: ${coords.lat.toFixed(6)}, ${coords.lng.toFixed(6)}`);
    lines.push(`Map: https://maps.google.com/?q=${coords.lat},${coords.lng}`);
  }

  const trimmed =
    context.transcript.length > 80
      ? context.transcript.slice(0, 80) + "..."
      : context.transcript;
  lines.push(`Voice: "${trimmed}"`);
  lines.push("- Rapid-Crisis App");

  return lines.join("\n");
}

/**
 * Opens the system SMS app. 
 * Fully compatible with standard npx expo start / Expo Go.
 */
export async function sendEmergencySMS(
  context: EmergencyContext
): Promise<SMSResult> {
  try {
    // 1. Get GPS (with 3s timeout)
    let coords: { lat: number; lng: number } | null = null;
    try {
      const locPromise = getEmergencyLocation();
      const timeout = new Promise<null>((r) => setTimeout(() => r(null), 3000));
      coords = await Promise.race([locPromise, timeout]);
    } catch {
      console.log("📍 Location skipped");
    }

    // 2. Build SMS
    const smsBody = buildSmsBody(context, coords);

    // 3. Check if SMS is available
    const isAvailable = await SMS.isAvailableAsync();
    if (!isAvailable) {
      return {
        success: false,
        smsSent: false,
        message: "SMS is not available on this device",
        location: coords,
        formattedSMS: smsBody,
      };
    }

    // 4. Open SMS Composer
    const { result } = await SMS.sendSMSAsync([EMERGENCY_NUMBER], smsBody);

    return {
      success: true,
      smsSent: result === "sent",
      message: result === "sent" ? "SMS Sent" : "SMS Cancelled/Failed",
      location: coords,
      formattedSMS: smsBody,
    };
  } catch (e: any) {
    console.log("📱 SMS error:", e);
    return {
      success: false,
      smsSent: false,
      message: e?.message || "Failed to open SMS app",
      location: null,
      formattedSMS: "",
    };
  }
}

// Dummy export to keep the type signature consistent for requestSmsPermission
export async function requestSmsPermission(): Promise<boolean> {
  return true; 
}

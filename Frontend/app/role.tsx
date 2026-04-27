import { useRouter } from "expo-router";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

export default function RoleSelector() {
  const router = useRouter();

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Select Role (Demo Mode)</Text>

      <TouchableOpacity
        style={styles.button}
        onPress={() => router.replace("/guest")}
      >
        <Text style={styles.text}>Guest</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.button}
        onPress={() => router.replace("/manager")}
      >
        <Text style={styles.text}>Manager</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.button}
        onPress={() => router.replace("/staff")}
      >
        <Text style={styles.text}>Staff</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", alignItems: "center" },
  title: { fontSize: 22, marginBottom: 30 },
  button: {
    padding: 15,
    backgroundColor: "#e63946",
    marginVertical: 10,
    width: 200,
    borderRadius: 10,
    alignItems: "center",
  },
  text: { color: "#fff", fontSize: 18 },
});

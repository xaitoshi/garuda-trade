import * as Haptics from "expo-haptics";

export async function tapLight() {
  try {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {
    /* simulator or web */
  }
}

export async function tapMedium() {
  try {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  } catch {
    /* simulator or web */
  }
}

export async function tapSuccess() {
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    /* simulator or web */
  }
}

export async function tapError() {
  try {
    await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
  } catch {
    /* simulator or web */
  }
}

export async function tapSelect() {
  try {
    await Haptics.selectionAsync();
  } catch {
    /* simulator or web */
  }
}

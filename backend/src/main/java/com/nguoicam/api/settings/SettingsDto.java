package com.nguoicam.api.settings;

import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;

public record SettingsDto(
    @Min(0) @Max(3) Integer fontLevel,
    Boolean highContrast,
    @DecimalMin("0.25") @DecimalMax("4.0") Double speechRate,
    DominantHand dominantHand,
    VoiceGender voiceGender,
    @Size(max = 500) String emergencyInfo,
    Boolean syncHistoryEnabled
) {
  public enum DominantHand {
    left,
    right
  }

  public enum VoiceGender {
    female,
    male
  }

  public static SettingsDto defaults() {
    return new SettingsDto(1, false, 1.0, DominantHand.right, VoiceGender.female, "", false);
  }
}


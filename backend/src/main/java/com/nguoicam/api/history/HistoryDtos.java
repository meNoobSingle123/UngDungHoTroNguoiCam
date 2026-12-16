package com.nguoicam.api.history;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.List;

public final class HistoryDtos {

  private HistoryDtos() {}

  public record HistoryItemDto(
      @NotBlank @Size(max = 120) String id,
      @NotBlank @Pattern(regexp = "me|other") String speaker,
      @NotBlank @Size(max = 500) String text,
      @NotNull Instant createdAt
  ) {}

  public record HistorySyncRequest(
      @NotNull @Size(max = 200) List<@Valid HistoryItemDto> items
  ) {}

  public record HistoryListResponse(
      List<HistoryItemDto> items
  ) {}
}

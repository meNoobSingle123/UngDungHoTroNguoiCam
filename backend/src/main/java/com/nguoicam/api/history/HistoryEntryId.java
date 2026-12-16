package com.nguoicam.api.history;

import jakarta.persistence.Column;
import jakarta.persistence.Embeddable;
import java.io.Serializable;
import java.util.Objects;
import java.util.UUID;

@Embeddable
public class HistoryEntryId implements Serializable {

  @Column(name = "user_id", nullable = false)
  private UUID userId;

  @Column(name = "entry_id", nullable = false, length = 120)
  private String entryId;

  protected HistoryEntryId() {}

  public HistoryEntryId(UUID userId, String entryId) {
    this.userId = userId;
    this.entryId = entryId;
  }

  public UUID getUserId() {
    return userId;
  }

  public String getEntryId() {
    return entryId;
  }

  @Override
  public boolean equals(Object o) {
    if (this == o) return true;
    if (!(o instanceof HistoryEntryId that)) return false;
    return Objects.equals(userId, that.userId) && Objects.equals(entryId, that.entryId);
  }

  @Override
  public int hashCode() {
    return Objects.hash(userId, entryId);
  }
}

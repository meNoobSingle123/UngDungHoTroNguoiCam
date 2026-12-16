package com.nguoicam.api.history;

import jakarta.persistence.Column;
import jakarta.persistence.EmbeddedId;
import jakarta.persistence.Entity;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "conversation_history")
public class HistoryEntryEntity {

  @EmbeddedId
  private HistoryEntryId id;

  @Column(name = "speaker", nullable = false, length = 16)
  private String speaker;

  @Column(name = "text", nullable = false, length = 500)
  private String text;

  @Column(name = "created_at", nullable = false)
  private Instant createdAt;

  protected HistoryEntryEntity() {}

  public HistoryEntryEntity(
      UUID userId,
      String entryId,
      String speaker,
      String text,
      Instant createdAt
  ) {
    this.id = new HistoryEntryId(userId, entryId);
    this.speaker = speaker;
    this.text = text;
    this.createdAt = createdAt;
  }

  public HistoryEntryId getId() {
    return id;
  }

  public String getSpeaker() {
    return speaker;
  }

  public String getText() {
    return text;
  }

  public Instant getCreatedAt() {
    return createdAt;
  }

  public void update(String speaker, String text, Instant createdAt) {
    this.speaker = speaker;
    this.text = text;
    this.createdAt = createdAt;
  }
}

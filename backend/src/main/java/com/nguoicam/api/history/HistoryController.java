package com.nguoicam.api.history;

import com.nguoicam.api.history.HistoryDtos.HistoryItemDto;
import com.nguoicam.api.history.HistoryDtos.HistoryListResponse;
import com.nguoicam.api.history.HistoryDtos.HistorySyncRequest;
import com.nguoicam.api.user.UserEntity;
import com.nguoicam.api.user.UserService;
import jakarta.validation.Valid;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/v1/history")
public class HistoryController {

  private static final int MAX_HISTORY_ENTRIES = 200;

  private final UserService userService;
  private final HistoryRepository historyRepository;

  public HistoryController(
      UserService userService,
      HistoryRepository historyRepository
  ) {
    this.userService = userService;
    this.historyRepository = historyRepository;
  }

  @GetMapping
  @Transactional
  public HistoryListResponse listHistory(
      @AuthenticationPrincipal Jwt jwt,
      @RequestParam(defaultValue = "200") int limit
  ) {
    UserEntity user = userService.getOrCreateByFirebaseUid(jwt.getSubject());
    int boundedLimit = Math.min(MAX_HISTORY_ENTRIES, Math.max(1, limit));
    return buildChronologicalResponse(user, boundedLimit);
  }

  @PostMapping("/sync")
  @Transactional
  public HistoryListResponse syncHistory(
      @AuthenticationPrincipal Jwt jwt,
      @Valid @RequestBody HistorySyncRequest request
  ) {
    UserEntity user = userService.getOrCreateByFirebaseUid(jwt.getSubject());
    for (HistoryItemDto dto : request.items()) {
      String cleanText = dto.text().trim();
      if (cleanText.isEmpty()) continue;
      HistoryEntryId pk = new HistoryEntryId(user.getId(), dto.id().trim());
      HistoryEntryEntity entity = historyRepository.findById(pk)
          .map(existing -> {
            existing.update(dto.speaker(), cleanText, dto.createdAt());
            return existing;
          })
          .orElseGet(() -> new HistoryEntryEntity(
              user.getId(),
              dto.id().trim(),
              dto.speaker(),
              cleanText,
              dto.createdAt()
          ));
      historyRepository.save(entity);
    }

    // Keep at most MAX_HISTORY_ENTRIES most recent rows per user.
    List<HistoryEntryEntity> allLatest = historyRepository.findLatestByUserId(
        user.getId(),
        PageRequest.of(0, MAX_HISTORY_ENTRIES + 200)
    );
    if (allLatest.size() > MAX_HISTORY_ENTRIES) {
      historyRepository.deleteAll(allLatest.subList(MAX_HISTORY_ENTRIES, allLatest.size()));
    }

    return buildChronologicalResponse(user, MAX_HISTORY_ENTRIES);
  }

  @DeleteMapping("/{entryId}")
  @Transactional
  public ResponseEntity<Void> deleteEntry(
      @AuthenticationPrincipal Jwt jwt,
      @PathVariable String entryId
  ) {
    UserEntity user = userService.getOrCreateByFirebaseUid(jwt.getSubject());
    historyRepository.deleteOneByUserIdAndEntryId(user.getId(), entryId);
    return ResponseEntity.noContent().build();
  }

  @DeleteMapping
  @Transactional
  public ResponseEntity<Void> clearHistory(@AuthenticationPrincipal Jwt jwt) {
    UserEntity user = userService.getOrCreateByFirebaseUid(jwt.getSubject());
    historyRepository.deleteAllByUserId(user.getId());
    return ResponseEntity.noContent().build();
  }

  private HistoryListResponse buildChronologicalResponse(UserEntity user, int limit) {
    List<HistoryEntryEntity> latestDesc = historyRepository.findLatestByUserId(
        user.getId(),
        PageRequest.of(0, limit)
    );
    List<HistoryItemDto> items = new ArrayList<>(latestDesc.size());
    for (HistoryEntryEntity entity : latestDesc) {
      items.add(new HistoryItemDto(
          entity.getId().getEntryId(),
          entity.getSpeaker(),
          entity.getText(),
          entity.getCreatedAt()
      ));
    }
    Collections.reverse(items);
    return new HistoryListResponse(items);
  }
}

package com.nguoicam.api.history;

import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface HistoryRepository extends JpaRepository<HistoryEntryEntity, HistoryEntryId> {

  @Query("SELECT h FROM HistoryEntryEntity h WHERE h.id.userId = :userId ORDER BY h.createdAt DESC")
  List<HistoryEntryEntity> findLatestByUserId(@Param("userId") UUID userId, Pageable pageable);

  @Modifying
  @Query("DELETE FROM HistoryEntryEntity h WHERE h.id.userId = :userId")
  void deleteAllByUserId(@Param("userId") UUID userId);

  @Modifying
  @Query("DELETE FROM HistoryEntryEntity h WHERE h.id.userId = :userId AND h.id.entryId = :entryId")
  void deleteOneByUserIdAndEntryId(@Param("userId") UUID userId, @Param("entryId") String entryId);
}

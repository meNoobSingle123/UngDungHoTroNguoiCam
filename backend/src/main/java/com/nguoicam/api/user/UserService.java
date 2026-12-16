package com.nguoicam.api.user;

import com.nguoicam.api.cards.ProcessedOpRepository;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class UserService {

  private final UserRepository userRepository;
  private final ProcessedOpRepository processedOpRepository;

  public UserService(
      UserRepository userRepository,
      ProcessedOpRepository processedOpRepository
  ) {
    this.userRepository = userRepository;
    this.processedOpRepository = processedOpRepository;
  }

  @Transactional
  public UserEntity getOrCreateByFirebaseUid(String firebaseUid) {
    return userRepository.findByFirebaseUid(firebaseUid)
        .orElseGet(() -> {
          userRepository.insertIfAbsent(UUID.randomUUID(), firebaseUid);
          return userRepository.findByFirebaseUid(firebaseUid)
              .orElseThrow();
        });
  }

  @Transactional
  public UserEntity syncProfileFromJwt(Jwt jwt) {
    UserEntity user = getOrCreateByFirebaseUid(jwt.getSubject());
    String email = jwt.getClaimAsString("email");
    if (email != null && !email.isBlank()) {
      user.setEmail(email.trim());
    }
    String name = jwt.getClaimAsString("name");
    if (name != null && !name.isBlank()) {
      user.setDisplayName(name.trim());
    }
    String provider = extractSignInProvider(jwt);
    if (provider != null) {
      user.setAuthProvider(provider);
    }
    user.setLastSeenAt(Instant.now());
    return userRepository.save(user);
  }

  private static String extractSignInProvider(Jwt jwt) {
    Object firebaseClaim = jwt.getClaim("firebase");
    if (firebaseClaim instanceof Map<?, ?> map) {
      Object raw = map.get("sign_in_provider");
      if (raw instanceof String s && !s.isBlank()) {
        if ("google.com".equalsIgnoreCase(s)) return "google";
        if ("password".equalsIgnoreCase(s)) return "password";
        return s.trim();
      }
    }
    return null;
  }

  @Transactional
  public void deleteByFirebaseUid(String firebaseUid) {
    userRepository.findByFirebaseUid(firebaseUid).ifPresent(user -> {
      processedOpRepository.deleteByUserId(user.getId());
      userRepository.delete(user);
    });
  }
}


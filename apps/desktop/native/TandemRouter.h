#pragma once
#if defined(_WIN32) && defined(TANDEM_BUILD)
# define TANDEM_API __declspec(dllexport)
#elif defined(_WIN32)
# define TANDEM_API __declspec(dllimport)
#else
# define TANDEM_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

enum TandemEvent {
    TANDEM_REJECT = 0, TANDEM_SPAWN, TANDEM_COLLECT, TANDEM_DEFEAT, TANDEM_OBJECTIVE,
    TANDEM_REWARD, TANDEM_CHOICE, TANDEM_TRAVEL, TANDEM_CINEMATIC, TANDEM_CHECKPOINT,
    TANDEM_POSE, TANDEM_EQUIP, TANDEM_ANIMATION, TANDEM_ABILITY, TANDEM_ACTION
};

// The engine's own SDK passes confirmed module/export IDs, both 32-byte identities
// from the trusted session and the read-only route table. No runtime patching.
// This is a classification result only. All mutations still require host authorization.
TANDEM_API unsigned TandemResolve(const unsigned char *routes, unsigned length,
    const unsigned char *fingerprint, const unsigned char *revision,
    unsigned moduleId, unsigned exportId, unsigned guest);

#ifdef __cplusplus
}
#endif

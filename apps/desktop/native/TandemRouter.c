#define TANDEM_BUILD
#include "TandemRouter.h"

static unsigned word(const unsigned char *p) {
    return (unsigned)p[0] | (unsigned)p[1] << 8 | (unsigned)p[2] << 16 | (unsigned)p[3] << 24;
}

unsigned TandemResolve(const unsigned char *routes, unsigned length,
    const unsigned char *fingerprint, const unsigned char *revision,
    unsigned moduleId, unsigned exportId, unsigned guest) {
    if (!routes || !fingerprint || !revision || length < 72 || guest > 1) return TANDEM_REJECT;
    unsigned count = word(routes + 4);
    if (word(routes) != 0x31524e54u || !count || count > TANDEM_ACTION || length != 72 + count * 12) return TANDEM_REJECT;
    for (unsigned i = 0; i < 32; i++) {
        if (routes[8+i] != fingerprint[i] || routes[40+i] != revision[i]) return TANDEM_REJECT;
    }
    unsigned previous = 0;
    unsigned output = TANDEM_REJECT;
    for (unsigned i = 0; i < count; i++) {
        const unsigned char *entry = routes + 72 + i * 12;
        unsigned module = word(entry), event = word(entry + 4), op = word(entry + 8);
        if (!module || module > 64 || !event || event > 160000 || op <= previous || op > TANDEM_ACTION) return TANDEM_REJECT;
        previous = op;
        if (module == moduleId && event == exportId) {
            if (output != TANDEM_REJECT) return TANDEM_REJECT;
            output = op;
        }
    }
    if (guest && output < TANDEM_POSE && output != TANDEM_COLLECT && output != TANDEM_DEFEAT &&
        output != TANDEM_OBJECTIVE) return TANDEM_REJECT;
    return output;
}

// Keep Darwin's struct statfs layout in the platform headers. A single
// lookup should not need a /sbin/mount subprocess or contact the server.
#ifdef __APPLE__
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#endif

// Only try a normal unmount. The existing helper handles permissions,
// held mounts and the platform-specific retry policy.
int checkout_unmount(const char *path) {
#ifdef __APPLE__
    return unmount(path, 0);
#else
    (void)path;
    return -1;
#endif
}

int checkout_mounted(const char *path) {
#ifdef __APPLE__
    struct statfs *entries = NULL;
    int count = getmntinfo_r_np(&entries, MNT_NOWAIT);
    if (count <= 0) return -1;
    int found = 0;
    for (int i = 0; i < count; ++i) {
        if (strcmp(entries[i].f_mntonname, path) != 0) continue;
        const char *from = entries[i].f_mntfromname;
        if (strncmp(from, "127.0.0.1:/", sizeof("127.0.0.1:/") - 1) == 0 ||
            strncmp(from, "//checkout@127.0.0.1:", sizeof("//checkout@127.0.0.1:") - 1) == 0) {
            found = 1;
            break;
        }
    }
    free(entries);
    return found;
#else
    (void)path;
    return -1;
#endif
}

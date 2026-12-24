#include "version.h"

#include <stdbool.h>
#include <stdio.h>
#include <string.h>

// Only accept canonical Mi marco release tags. Bound fields before parsing them.
static bool number(const char **part)
{
    size_t n = strspn(*part, "0123456789");
    if (n == 0 || n > 9 || (n > 1 && **part == '0'))
        return false;
    *part += n;
    return true;
}

bool version_is_marco(const char *tag)
{
    const char *p = tag;
    return tag && strlen(tag) < 32 && *p++ == 'v' && number(&p) && *p++ == '.' && number(&p) &&
           *p++ == '.' && number(&p) && strncmp(p, "-marco.", 7) == 0 && (p += 7, number(&p)) &&
           !*p;
}

int version_compare(const char *v1, const char *v2)
{
    if (v1[0] == 'v')
        v1++;
    if (v2[0] == 'v')
        v2++;

    bool v1_is_dev = version_is_dev(v1);
    bool v2_is_dev = version_is_dev(v2);

    if (v1_is_dev && !v2_is_dev) {
        return -1;
    }
    if (!v1_is_dev && v2_is_dev) {
        return 1;
    }
    if (v1_is_dev && v2_is_dev) {
        return strcmp(v1, v2);
    }

    int v1_major = 0, v1_minor = 0, v1_patch = 0;
    int v2_major = 0, v2_minor = 0, v2_patch = 0;

    int build1 = 0, build2 = 0;
    sscanf(v1, "%d.%d.%d-marco.%d", &v1_major, &v1_minor, &v1_patch, &build1);
    sscanf(v2, "%d.%d.%d-marco.%d", &v2_major, &v2_minor, &v2_patch, &build2);

    if (v1_major != v2_major)
        return v1_major - v2_major;
    if (v1_minor != v2_minor)
        return v1_minor - v2_minor;
    if (v1_patch != v2_patch)
        return v1_patch - v2_patch;
    return build1 - build2;
}

bool version_is_dev(const char *version)
{
    return strncmp(version, "dev-", 4) == 0;
}

// 仅在 macOS CI 的临时钥匙串内读写固定测试值。
#include <Security/Security.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 4 || SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) return 1;
    SecKeychainRef keychain;
    if (SecKeychainOpen(argv[1], &keychain) != errSecSuccess) return 1;
    const char *service = argv[2];
    if (strcmp(argv[3], "write") == 0) {
        OSStatus status = SecKeychainAddGenericPassword(keychain, strlen(service), service,
            5, "probe", 6, "sample", NULL);
        if (status) fprintf(stderr, "SecKeychainAddGenericPassword: %d\n", (int)status);
        return status != errSecSuccess;
    }
    UInt32 length = 0;
    void *value = NULL;
    OSStatus status = SecKeychainFindGenericPassword(keychain, strlen(service), service,
        5, "probe", &length, &value, NULL);
    printf("v%d read: OSStatus %d\n", VERSION, (int)status);
    if (status == errSecInteractionNotAllowed || status == errSecAuthFailed) return 2;
    if (status) return 1;
    int mismatch = length != 6 || memcmp(value, "sample", 6);
    SecKeychainItemFreeContent(NULL, value);
    return mismatch;
}

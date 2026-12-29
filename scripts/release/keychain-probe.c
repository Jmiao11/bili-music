// 仅在 macOS CI 的临时钥匙串内读写固定测试值。
#include <Security/Security.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 4) return 1;
    OSStatus status = SecKeychainSetUserInteractionAllowed(false);
    if (status) {
        printf("v%d disable interaction: OSStatus %d\n", VERSION, (int)status);
        return 1;
    }
    SecKeychainRef keychain;
    status = SecKeychainOpen(argv[1], &keychain);
    if (status) {
        printf("v%d open: OSStatus %d\n", VERSION, (int)status);
        return 1;
    }
    const char *service = argv[2];
    if (strcmp(argv[3], "write") == 0) {
        status = SecKeychainAddGenericPassword(keychain, strlen(service), service,
            5, "probe", 6, "sample", NULL);
        printf("v%d write: OSStatus %d\n", VERSION, (int)status);
        return status != errSecSuccess;
    }
    UInt32 length = 0;
    void *value = NULL;
    status = SecKeychainFindGenericPassword(keychain, strlen(service), service,
        5, "probe", &length, &value, NULL);
    printf("v%d read: OSStatus %d\n", VERSION, (int)status);
    if (status == errSecInteractionNotAllowed || status == errSecAuthFailed) return 2;
    if (status) return 1;
    int mismatch = length != 6 || memcmp(value, "sample", 6);
    SecKeychainItemFreeContent(NULL, value);
    return mismatch;
}

#include <libimobiledevice/house_arrest.h>
#include <libimobiledevice/installation_proxy.h>
#include <libimobiledevice/libimobiledevice.h>
#include <plist/plist.h>

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

static void report_error(const char *operation, int code)
{
    fprintf(stderr, "%s failed (libimobiledevice code %d)\n", operation, code);
}

static char *get_plist_string(plist_t dictionary, const char *key)
{
    plist_t node = plist_dict_get_item(dictionary, key);
    char *value = NULL;
    if (node) {
        plist_get_string_val(node, &value);
    }
    return value;
}

static int contains_fishdom(const char *value)
{
    static const char needle[] = "fishdom";
    if (!value) {
        return 0;
    }

    size_t value_length = strlen(value);
    for (size_t i = 0; i + sizeof(needle) - 1 <= value_length; i++) {
        size_t j = 0;
        while (j < sizeof(needle) - 1 &&
               tolower((unsigned char)value[i + j]) == needle[j]) {
            j++;
        }
        if (j == sizeof(needle) - 1) {
            return 1;
        }
    }
    return 0;
}

static int list_fishdom_apps(const char *udid)
{
    idevice_t device = NULL;
    instproxy_client_t client = NULL;
    plist_t options = NULL;
    plist_t apps = NULL;
    int result = 1;

    idevice_error_t device_error = idevice_new(&device, udid);
    if (device_error != IDEVICE_E_SUCCESS) {
        report_error("Connecting to iOS device", device_error);
        goto cleanup;
    }

    instproxy_error_t proxy_error =
        instproxy_client_start_service(device, &client, "bug-report-assistant");
    if (proxy_error != INSTPROXY_E_SUCCESS) {
        report_error("Starting app-list service", proxy_error);
        goto cleanup;
    }

    options = instproxy_client_options_new();
    if (!options) {
        fprintf(stderr, "Could not allocate app-list options\n");
        goto cleanup;
    }
    instproxy_client_options_add(options, "ApplicationType", "User", NULL);

    proxy_error = instproxy_browse(client, options, &apps);
    if (proxy_error != INSTPROXY_E_SUCCESS || !apps) {
        report_error("Listing installed apps", proxy_error);
        goto cleanup;
    }

    uint32_t count = plist_array_get_size(apps);
    for (uint32_t i = 0; i < count; i++) {
        plist_t app = plist_array_get_item(apps, i);
        char *bundle_id = get_plist_string(app, "CFBundleIdentifier");
        char *display_name = get_plist_string(app, "CFBundleDisplayName");
        char *app_name = get_plist_string(app, "CFBundleName");

        if (contains_fishdom(bundle_id) || contains_fishdom(display_name) ||
            contains_fishdom(app_name)) {
            if (bundle_id) {
                puts(bundle_id);
            }
        }

        if (bundle_id) {
            plist_mem_free(bundle_id);
        }
        if (display_name) {
            plist_mem_free(display_name);
        }
        if (app_name) {
            plist_mem_free(app_name);
        }
    }
    result = 0;

cleanup:
    if (apps) {
        plist_free(apps);
    }
    if (options) {
        plist_free(options);
    }
    if (client) {
        instproxy_client_free(client);
    }
    if (device) {
        idevice_free(device);
    }
    return result;
}

static int copy_remote_file(afc_client_t afc, const char *remote_path,
                            const char *local_path)
{
    uint64_t handle = 0;
    afc_error_t error =
        afc_file_open(afc, remote_path, AFC_FOPEN_RDONLY, &handle);
    if (error != AFC_E_SUCCESS) {
        fprintf(stderr, "Could not open iOS file `%s` (AFC code %d)\n",
                remote_path, error);
        return 1;
    }

    int descriptor = open(local_path, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (descriptor < 0) {
        fprintf(stderr, "Could not create local artifact `%s`: %s\n",
                local_path, strerror(errno));
        afc_file_close(afc, handle);
        return 1;
    }

    FILE *output = fdopen(descriptor, "wb");
    if (!output) {
        fprintf(stderr, "Could not open local artifact stream: %s\n",
                strerror(errno));
        close(descriptor);
        unlink(local_path);
        afc_file_close(afc, handle);
        return 1;
    }

    int result = 0;
    char buffer[64 * 1024];
    for (;;) {
        uint32_t bytes_read = 0;
        error = afc_file_read(afc, handle, buffer, sizeof(buffer), &bytes_read);
        if (error != AFC_E_SUCCESS) {
            fprintf(stderr, "Could not read iOS file `%s` (AFC code %d)\n",
                    remote_path, error);
            result = 1;
            break;
        }
        if (bytes_read == 0) {
            break;
        }
        if (fwrite(buffer, 1, bytes_read, output) != bytes_read) {
            fprintf(stderr, "Could not write local artifact `%s`: %s\n",
                    local_path, strerror(errno));
            result = 1;
            break;
        }
    }

    if (fflush(output) != 0 || fsync(fileno(output)) != 0) {
        fprintf(stderr, "Could not flush local artifact `%s`: %s\n",
                local_path, strerror(errno));
        result = 1;
    }
    if (fclose(output) != 0) {
        fprintf(stderr, "Could not close local artifact `%s`: %s\n",
                local_path, strerror(errno));
        result = 1;
    }
    if (afc_file_close(afc, handle) != AFC_E_SUCCESS) {
        fprintf(stderr, "Could not close remote artifact `%s`\n", remote_path);
        result = 1;
    }

    if (result != 0) {
        unlink(local_path);
    }
    return result;
}

static int copy_bug_files(const char *udid, const char *bundle_id,
                          const char *destination)
{
    idevice_t device = NULL;
    house_arrest_client_t house_arrest = NULL;
    afc_client_t afc = NULL;
    plist_t result_plist = NULL;
    int result = 1;
    char game_info_path[PATH_MAX] = {0};
    char logs_directory[PATH_MAX] = {0};
    char log_path[PATH_MAX] = {0};

    if (snprintf(game_info_path, sizeof(game_info_path), "%s/GameInfo.xml",
                 destination) >= (int)sizeof(game_info_path) ||
        snprintf(logs_directory, sizeof(logs_directory), "%s/Logs",
                 destination) >= (int)sizeof(logs_directory) ||
        snprintf(log_path, sizeof(log_path), "%s/log.txt", logs_directory) >=
            (int)sizeof(log_path)) {
        fprintf(stderr, "Local destination path is too long\n");
        goto cleanup;
    }

    struct stat destination_stat;
    if (stat(destination, &destination_stat) != 0 ||
        !S_ISDIR(destination_stat.st_mode)) {
        fprintf(stderr, "Local destination is not a directory\n");
        goto cleanup;
    }
    if (mkdir(logs_directory, 0700) != 0) {
        fprintf(stderr, "Could not create local Logs directory: %s\n",
                strerror(errno));
        goto cleanup;
    }

    idevice_error_t device_error = idevice_new(&device, udid);
    if (device_error != IDEVICE_E_SUCCESS) {
        report_error("Connecting to iOS device", device_error);
        goto cleanup;
    }

    house_arrest_error_t arrest_error = house_arrest_client_start_service(
        device, &house_arrest, "bug-report-assistant");
    if (arrest_error != HOUSE_ARREST_E_SUCCESS) {
        report_error("Starting House Arrest service", arrest_error);
        goto cleanup;
    }

    arrest_error =
        house_arrest_send_command(house_arrest, "VendDocuments", bundle_id);
    if (arrest_error != HOUSE_ARREST_E_SUCCESS) {
        report_error("Requesting app Documents container", arrest_error);
        goto cleanup;
    }

    arrest_error = house_arrest_get_result(house_arrest, &result_plist);
    if (arrest_error != HOUSE_ARREST_E_SUCCESS || !result_plist) {
        report_error("Checking House Arrest result", arrest_error);
        goto cleanup;
    }

    char *status = get_plist_string(result_plist, "Status");
    char *device_message = get_plist_string(result_plist, "Error");
    if (device_message || !status || strcmp(status, "Complete") != 0) {
        fprintf(stderr, "Device refused the Documents container%s%s\n",
                device_message ? ": " : "",
                device_message ? device_message : "");
        if (status) {
            plist_mem_free(status);
        }
        if (device_message) {
            plist_mem_free(device_message);
        }
        goto cleanup;
    }
    plist_mem_free(status);
    plist_free(result_plist);
    result_plist = NULL;

    afc_error_t afc_error =
        afc_client_new_from_house_arrest_client(house_arrest, &afc);
    if (afc_error != AFC_E_SUCCESS) {
        report_error("Opening AFC Documents session", afc_error);
        goto cleanup;
    }

    if (copy_remote_file(afc, "/Documents/GameInfo.xml", game_info_path) != 0 ||
        copy_remote_file(afc, "/Documents/Logs/log.txt", log_path) != 0) {
        goto cleanup;
    }
    result = 0;

cleanup:
    if (afc) {
        afc_client_free(afc);
    }
    if (result_plist) {
        plist_free(result_plist);
    }
    if (house_arrest) {
        house_arrest_client_free(house_arrest);
    }
    if (device) {
        idevice_free(device);
    }
    if (result != 0) {
        if (game_info_path[0]) {
            unlink(game_info_path);
        }
        if (log_path[0]) {
            unlink(log_path);
        }
        if (logs_directory[0]) {
            rmdir(logs_directory);
        }
    }
    return result;
}

typedef struct {
    char path[PATH_MAX];
    int64_t modified_at;
    uint64_t size;
    int found;
} latest_media_t;

typedef int (*media_file_check_t)(const char *name);

static const char *get_afc_attribute(char **attributes, const char *key)
{
    for (size_t i = 0; attributes && attributes[i] && attributes[i + 1];
         i += 2) {
        if (strcmp(attributes[i], key) == 0) {
            return attributes[i + 1];
        }
    }
    return NULL;
}

static int parse_afc_number(const char *value, int64_t *number)
{
    if (!value || !*value) {
        return 1;
    }

    char *end = NULL;
    errno = 0;
    long long parsed = strtoll(value, &end, 10);
    if (errno != 0 || end == value || *end != '\0' || parsed < 0) {
        return 1;
    }
    *number = (int64_t)parsed;
    return 0;
}

static int is_video_file(const char *name)
{
    size_t length = strlen(name);
    if (length < 4) {
        return 0;
    }
    const char *extension = name + length - 4;
    return strcasecmp(extension, ".mov") == 0 ||
           strcasecmp(extension, ".mp4") == 0 ||
           strcasecmp(extension, ".m4v") == 0;
}

static int is_photo_file(const char *name)
{
    const char *extension = strrchr(name, '.');
    if (!extension) {
        return 0;
    }

    return strcasecmp(extension, ".jpg") == 0 ||
           strcasecmp(extension, ".jpeg") == 0 ||
           strcasecmp(extension, ".heic") == 0 ||
           strcasecmp(extension, ".heif") == 0 ||
           strcasecmp(extension, ".png") == 0 ||
           strcasecmp(extension, ".tif") == 0 ||
           strcasecmp(extension, ".tiff") == 0 ||
           strcasecmp(extension, ".dng") == 0;
}

static int scan_media_directory(afc_client_t afc, const char *directory,
                                unsigned int depth, latest_media_t *latest,
                                media_file_check_t is_media_file,
                                const char *media_label)
{
    if (depth > 8) {
        fprintf(stderr, "Media directory nesting is too deep\n");
        return 1;
    }

    char **entries = NULL;
    afc_error_t error = afc_read_directory(afc, directory, &entries);
    if (error != AFC_E_SUCCESS || !entries) {
        fprintf(stderr, "Could not list iOS media directory `%s` (AFC code %d)\n",
                directory, error);
        return 1;
    }

    int result = 0;
    for (char **entry = entries; *entry; entry++) {
        if (strcmp(*entry, ".") == 0 || strcmp(*entry, "..") == 0) {
            continue;
        }

        char path[PATH_MAX];
        int path_length = snprintf(path, sizeof(path), "%s/%s", directory, *entry);
        if (path_length < 0 || path_length >= (int)sizeof(path)) {
            fprintf(stderr, "iOS media path is too long\n");
            result = 1;
            break;
        }

        char **attributes = NULL;
        error = afc_get_file_info(afc, path, &attributes);
        if (error != AFC_E_SUCCESS || !attributes) {
            fprintf(stderr, "Could not read metadata for an iOS media item (AFC code %d)\n",
                    error);
            result = 1;
            break;
        }

        const char *kind = get_afc_attribute(attributes, "st_ifmt");
        if (kind && strcmp(kind, "S_IFDIR") == 0) {
            result = scan_media_directory(afc, path, depth + 1, latest,
                                          is_media_file, media_label);
        } else if (is_media_file(*entry)) {
            int64_t modified_at = 0;
            int64_t size = 0;
            const char *mtime_text = get_afc_attribute(attributes, "st_mtime");
            const char *size_text = get_afc_attribute(attributes, "st_size");
            if (parse_afc_number(mtime_text, &modified_at) != 0 ||
                parse_afc_number(size_text, &size) != 0) {
                fprintf(stderr, "%s metadata is incomplete; cannot choose the newest file\n",
                        media_label);
                result = 1;
            } else if (!latest->found || modified_at > latest->modified_at) {
                if (snprintf(latest->path, sizeof(latest->path), "%s", path) >=
                    (int)sizeof(latest->path)) {
                    fprintf(stderr, "iOS %s path is too long\n", media_label);
                    result = 1;
                } else {
                    latest->modified_at = modified_at;
                    latest->size = (uint64_t)size;
                    latest->found = 1;
                }
            }
        }

        afc_dictionary_free(attributes);
        if (result != 0) {
            break;
        }
    }

    afc_dictionary_free(entries);
    return result;
}

static int find_latest_media(const char *udid, media_file_check_t is_media_file,
                             const char *media_label,
                             const char *empty_result_message)
{
    idevice_t device = NULL;
    afc_client_t afc = NULL;
    latest_media_t latest = {0};
    int result = 1;

    idevice_error_t device_error = idevice_new(&device, udid);
    if (device_error != IDEVICE_E_SUCCESS) {
        report_error("Connecting to iOS device", device_error);
        goto cleanup;
    }

    afc_error_t afc_error =
        afc_client_start_service(device, &afc, "bug-report-assistant");
    if (afc_error != AFC_E_SUCCESS) {
        fprintf(stderr,
                "Could not start the iOS media AFC service (code %d). "
                "Keep the iPhone unlocked and trusted over USB, then retry.\n",
                afc_error);
        goto cleanup;
    }

    if (scan_media_directory(afc, "/DCIM", 0, &latest, is_media_file,
                              media_label) != 0) {
        goto cleanup;
    }
    if (!latest.found) {
        fprintf(stderr, "%s\n", empty_result_message);
        goto cleanup;
    }

    int64_t modified_at_seconds = latest.modified_at;
    if (modified_at_seconds >= INT64_C(100000000000000000)) {
        modified_at_seconds /= INT64_C(1000000000);
    } else if (modified_at_seconds >= INT64_C(1000000000000)) {
        modified_at_seconds /= INT64_C(1000);
    }

    printf("%s\t%lld\t%llu\n", latest.path,
           (long long)modified_at_seconds, (unsigned long long)latest.size);
    result = 0;

cleanup:
    if (afc) {
        afc_client_free(afc);
    }
    if (device) {
        idevice_free(device);
    }
    return result;
}

static int find_latest_video(const char *udid)
{
    return find_latest_media(udid, is_video_file, "video",
                             "No supported video files were found in /DCIM");
}

static int find_latest_photo(const char *udid)
{
    return find_latest_media(udid, is_photo_file, "photo",
                             "No supported photo files were found in /DCIM");
}

static int copy_media_file(const char *udid, const char *remote_path,
                           const char *local_path,
                           media_file_check_t is_media_file,
                           const char *media_label)
{
    const char *filename = strrchr(remote_path, '/');
    if (strncmp(remote_path, "/DCIM/", 6) != 0 ||
        strstr(remote_path, "/../") || strstr(remote_path, "/./") ||
        strchr(remote_path, '\n') || strchr(remote_path, '\r') ||
        !filename || !is_media_file(filename + 1)) {
        fprintf(stderr, "%s path must refer to a supported file under /DCIM\n",
                media_label);
        return 1;
    }

    idevice_t device = NULL;
    afc_client_t afc = NULL;
    int result = 1;

    idevice_error_t device_error = idevice_new(&device, udid);
    if (device_error != IDEVICE_E_SUCCESS) {
        report_error("Connecting to iOS device", device_error);
        goto cleanup;
    }

    afc_error_t afc_error =
        afc_client_start_service(device, &afc, "bug-report-assistant");
    if (afc_error != AFC_E_SUCCESS) {
        fprintf(stderr,
                "Could not start the iOS media AFC service (code %d). "
                "Keep the iPhone unlocked and trusted over USB, then retry.\n",
                afc_error);
        goto cleanup;
    }

    result = copy_remote_file(afc, remote_path, local_path);

cleanup:
    if (afc) {
        afc_client_free(afc);
    }
    if (device) {
        idevice_free(device);
    }
    return result;
}

static int copy_media_video(const char *udid, const char *remote_path,
                            const char *local_path)
{
    return copy_media_file(udid, remote_path, local_path, is_video_file,
                           "Video");
}

static int copy_media_photo(const char *udid, const char *remote_path,
                            const char *local_path)
{
    return copy_media_file(udid, remote_path, local_path, is_photo_file,
                           "Photo");
}

int main(int argc, char **argv)
{
    if (argc == 3 && strcmp(argv[1], "list") == 0) {
        return list_fishdom_apps(argv[2]);
    }
    if (argc == 5 && strcmp(argv[1], "copy") == 0) {
        return copy_bug_files(argv[2], argv[3], argv[4]);
    }
    if (argc == 3 && strcmp(argv[1], "latest-video") == 0) {
        return find_latest_video(argv[2]);
    }
    if (argc == 3 && strcmp(argv[1], "latest-photo") == 0) {
        return find_latest_photo(argv[2]);
    }
    if (argc == 5 && strcmp(argv[1], "copy-video") == 0) {
        return copy_media_video(argv[2], argv[3], argv[4]);
    }
    if (argc == 5 && strcmp(argv[1], "copy-photo") == 0) {
        return copy_media_photo(argv[2], argv[3], argv[4]);
    }

    fprintf(stderr,
            "Usage: ios-artifact-helper list <device-udid>\n"
            "       ios-artifact-helper copy <device-udid> <bundle-id> <destination>\n"
            "       ios-artifact-helper latest-video <device-udid>\n"
            "       ios-artifact-helper copy-video <device-udid> <remote-path> <destination>\n"
            "       ios-artifact-helper latest-photo <device-udid>\n"
            "       ios-artifact-helper copy-photo <device-udid> <remote-path> <destination>\n");
    return 2;
}

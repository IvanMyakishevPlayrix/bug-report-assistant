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
        fprintf(stderr, "Could not open app document `%s` (AFC code %d)\n",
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
            fprintf(stderr, "Could not read app document `%s` (AFC code %d)\n",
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

int main(int argc, char **argv)
{
    if (argc == 3 && strcmp(argv[1], "list") == 0) {
        return list_fishdom_apps(argv[2]);
    }
    if (argc == 5 && strcmp(argv[1], "copy") == 0) {
        return copy_bug_files(argv[2], argv[3], argv[4]);
    }

    fprintf(stderr,
            "Usage: ios-artifact-helper list <device-udid>\n"
            "       ios-artifact-helper copy <device-udid> <bundle-id> <destination>\n");
    return 2;
}

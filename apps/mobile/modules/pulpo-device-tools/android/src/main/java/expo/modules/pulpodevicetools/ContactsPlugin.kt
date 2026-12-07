package expo.modules.pulpodevicetools

import android.Manifest
import android.net.Uri
import android.provider.ContactsContract

class ContactsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("contacts_search")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.READ_CONTACTS)) {
      return PhoneToolResult.Failure("permission_denied", "Contacts permission is required to search contacts.")
    }

    val query = ToolArgs.string(args, "query", "name", "search")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: query.")
    val limit = (ToolArgs.int(args, "limit") ?: 20).coerceIn(1, 20)

    val resolver = toolContext.context.contentResolver
    val matchedContactIds = LinkedHashSet<Long>()
    val displayNames = mutableMapOf<Long, String>()

    // 1. Match by display name via ContactsContract.Contacts.CONTENT_FILTER_URI
    val nameUri = Uri.withAppendedPath(ContactsContract.Contacts.CONTENT_FILTER_URI, Uri.encode(query))
    resolver.query(
      nameUri,
      arrayOf(ContactsContract.Contacts._ID, ContactsContract.Contacts.DISPLAY_NAME_PRIMARY),
      null,
      null,
      "${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} ASC",
    )?.use { cursor ->
      while (cursor.moveToNext() && matchedContactIds.size < limit) {
        val id = cursor.getLong(0)
        val name = cursor.getString(1).orEmpty()
        matchedContactIds.add(id)
        if (name.isNotBlank()) displayNames[id] = name
      }
    }

    // 2. Match by phone number if under limit
    if (matchedContactIds.size < limit) {
      val phoneUri = Uri.withAppendedPath(
        ContactsContract.CommonDataKinds.Phone.CONTENT_FILTER_URI,
        Uri.encode(query),
      )
      resolver.query(
        phoneUri,
        arrayOf(
          ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
          ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME_PRIMARY,
        ),
        null,
        null,
        null,
      )?.use { cursor ->
        while (cursor.moveToNext() && matchedContactIds.size < limit) {
          val id = cursor.getLong(0)
          val name = cursor.getString(1).orEmpty()
          matchedContactIds.add(id)
          if (name.isNotBlank()) displayNames.putIfAbsent(id, name)
        }
      }
    }

    // 3. Match by email if under limit
    if (matchedContactIds.size < limit) {
      val emailUri = Uri.withAppendedPath(
        ContactsContract.CommonDataKinds.Email.CONTENT_FILTER_URI,
        Uri.encode(query),
      )
      resolver.query(
        emailUri,
        arrayOf(
          ContactsContract.CommonDataKinds.Email.CONTACT_ID,
          ContactsContract.CommonDataKinds.Email.DISPLAY_NAME_PRIMARY,
        ),
        null,
        null,
        null,
      )?.use { cursor ->
        while (cursor.moveToNext() && matchedContactIds.size < limit) {
          val id = cursor.getLong(0)
          val name = cursor.getString(1).orEmpty()
          matchedContactIds.add(id)
          if (name.isNotBlank()) displayNames.putIfAbsent(id, name)
        }
      }
    }

    val contacts = matchedContactIds.take(limit).map { contactId ->
      val phones = mutableListOf<String>()
      resolver.query(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER),
        "${ContactsContract.CommonDataKinds.Phone.CONTACT_ID} = ?",
        arrayOf(contactId.toString()),
        null,
      )?.use { c ->
        while (c.moveToNext()) {
          val number = c.getString(0)?.trim()
          if (!number.isNullOrEmpty() && !phones.contains(number)) phones.add(number)
        }
      }

      val emails = mutableListOf<String>()
      resolver.query(
        ContactsContract.CommonDataKinds.Email.CONTENT_URI,
        arrayOf(ContactsContract.CommonDataKinds.Email.ADDRESS),
        "${ContactsContract.CommonDataKinds.Email.CONTACT_ID} = ?",
        arrayOf(contactId.toString()),
        null,
      )?.use { c ->
        while (c.moveToNext()) {
          val addr = c.getString(0)?.trim()
          if (!addr.isNullOrEmpty() && !emails.contains(addr)) emails.add(addr)
        }
      }

      val name = displayNames[contactId] ?: "(No name)"
      mapOf(
        "id" to contactId.toString(),
        "name" to name,
        "phones" to phones,
        "emails" to emails,
      )
    }

    val summary = if (contacts.isEmpty()) {
      "No contacts matched \"$query\"."
    } else {
      val lines = contacts.map { contact ->
        val parts = mutableListOf<String>()
        val phones = (contact["phones"] as? List<*>)?.filterIsInstance<String>().orEmpty()
        val emails = (contact["emails"] as? List<*>)?.filterIsInstance<String>().orEmpty()
        if (phones.isNotEmpty()) parts.add("phone: ${phones.joinToString(", ")}")
        if (emails.isNotEmpty()) parts.add("email: ${emails.joinToString(", ")}")
        val details = if (parts.isEmpty()) "" else " (${parts.joinToString("; ")})"
        "- ${contact["name"]}$details"
      }
      "Found ${contacts.size} contact(s):\n${lines.joinToString("\n")}"
    }

    return PhoneToolResult.Success(
      text = summary,
      data = mapOf("contacts" to contacts, "count" to contacts.size),
    )
  }
}

package expo.modules.pulpodevicetools

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.provider.ContactsContract

class ContactsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("contacts_search", "contacts_add")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "contacts_search" -> searchContacts(args, toolContext)
      "contacts_add" -> addContact(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported contacts tool: $tool")
    }
  }

  /**
   * Opens the system "add to contact" flow prefilled with these details: the user picks an
   * existing contact or creates a new one and saves it themselves, so no WRITE_CONTACTS.
   */
  private fun addContact(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val name = ToolArgs.string(args, "name")
    val phone = ToolArgs.string(args, "phoneNumber", "phone")
    val email = ToolArgs.string(args, "email")
    val company = ToolArgs.string(args, "company")
    val notes = ToolArgs.string(args, "notes")
    if (listOf(name, phone, email, company, notes).all { it == null }) {
      return PhoneToolResult.Failure(
        "invalid_arguments",
        "Provide at least one of name, phoneNumber, email, company, or notes.",
      )
    }

    val intent = Intent(Intent.ACTION_INSERT_OR_EDIT).apply {
      type = ContactsContract.Contacts.CONTENT_ITEM_TYPE
      if (name != null) putExtra(ContactsContract.Intents.Insert.NAME, name)
      if (phone != null) putExtra(ContactsContract.Intents.Insert.PHONE, phone)
      if (email != null) putExtra(ContactsContract.Intents.Insert.EMAIL, email)
      if (company != null) putExtra(ContactsContract.Intents.Insert.COMPANY, company)
      if (notes != null) putExtra(ContactsContract.Intents.Insert.NOTES, notes)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    val opened = runCatching {
      toolContext.context.startActivity(intent)
      true
    }.getOrDefault(false)
    if (!opened) {
      return PhoneToolResult.Failure("unavailable", "No contacts app is available on this device.")
    }

    val details = listOfNotNull(
      name,
      phone?.let { "phone $it" },
      email?.let { "email $it" },
      company?.let { "company $it" },
    ).joinToString(", ").ifEmpty { "the notes" }
    return PhoneToolResult.Success(
      text = "Opened the contacts app prefilled with $details. The user picks an existing contact or creates a new one, then saves it.",
      data = buildMap {
        if (name != null) put("name", name)
        if (phone != null) put("phoneNumber", phone)
        if (email != null) put("email", email)
        if (company != null) put("company", company)
        put("saved", false)
      },
    )
  }

  private fun searchContacts(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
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

    val selectedIds = matchedContactIds.take(limit)
    val phonesByContact = mutableMapOf<Long, MutableList<String>>()
    val emailsByContact = mutableMapOf<Long, MutableList<String>>()

    if (selectedIds.isNotEmpty()) {
      val placeholders = selectedIds.joinToString(",") { "?" }
      val selectionArgs = Array(selectedIds.size) { index -> selectedIds[index].toString() }

      resolver.query(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        arrayOf(
          ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
          ContactsContract.CommonDataKinds.Phone.NUMBER,
        ),
        "${ContactsContract.CommonDataKinds.Phone.CONTACT_ID} IN ($placeholders)",
        selectionArgs,
        null,
      )?.use { c ->
        while (c.moveToNext()) {
          val contactId = c.getLong(0)
          val number = c.getString(1)?.trim()
          if (!number.isNullOrEmpty()) {
            val list = phonesByContact.getOrPut(contactId) { mutableListOf() }
            if (!list.contains(number)) list.add(number)
          }
        }
      }

      resolver.query(
        ContactsContract.CommonDataKinds.Email.CONTENT_URI,
        arrayOf(
          ContactsContract.CommonDataKinds.Email.CONTACT_ID,
          ContactsContract.CommonDataKinds.Email.ADDRESS,
        ),
        "${ContactsContract.CommonDataKinds.Email.CONTACT_ID} IN ($placeholders)",
        selectionArgs,
        null,
      )?.use { c ->
        while (c.moveToNext()) {
          val contactId = c.getLong(0)
          val addr = c.getString(1)?.trim()
          if (!addr.isNullOrEmpty()) {
            val list = emailsByContact.getOrPut(contactId) { mutableListOf() }
            if (!list.contains(addr)) list.add(addr)
          }
        }
      }
    }

    val contacts = selectedIds.map { contactId ->
      val name = displayNames[contactId] ?: "(No name)"
      mapOf(
        "id" to contactId.toString(),
        "name" to name,
        "phones" to (phonesByContact[contactId] ?: emptyList<String>()),
        "emails" to (emailsByContact[contactId] ?: emptyList<String>()),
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

int smb2_tree_connect(struct ksmbd_work *work)
{
    /* Request parsing and share-name lookup omitted. */

    status = ksmbd_tree_conn_connect(work, name);
    // ERRPATH [ENFORCED]: The success check guards use.
    if (status.ret == KSMBD_TREE_CONN_STATUS_OK)
        // LIFECYCLE [UNRESOLVED]: No creator reference;
        // another channel can log off and free this tree.
        rsp->hdr.Id.SyncId.TreeId =
            cpu_to_le32(status.tree_conn->id);
    else
        goto out_err1;

    share = status.tree_conn->share_conf;
    /* ShareType and MaximalAccess construction omitted. */
    status.tree_conn->maximal_access =
        le32_to_cpu(rsp->MaximalAccess);
    if (conn->posix_ext_supported)
        status.tree_conn->posix_extensions = true;

    // LOCK [ENFORCED]: State publication is serialized.
    // This lock does not retain the allocation.
    down_write(&sess->tree_conns_lock);
    status.tree_conn->t_state = TREE_CONNECTED;
    up_write(&sess->tree_conns_lock);

    /* Response and error handling omitted. */
}

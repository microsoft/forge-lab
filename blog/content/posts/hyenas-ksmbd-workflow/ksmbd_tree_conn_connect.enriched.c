struct ksmbd_tree_conn_status
ksmbd_tree_conn_connect(struct ksmbd_work *work,
                        const char *share_name)
{
    /* Allocation and share-policy approval omitted. */

    tree_conn->share_conf = sc;
    // INV [ENFORCED]: Ordinary lookup rejects TREE_NEW.
    tree_conn->t_state = TREE_NEW;
    status.tree_conn = tree_conn;
    atomic_set(&tree_conn->refcount, 1);

    // LOCK [ENFORCED]: Insertion shares teardown's lock.
    // LIFECYCLE [UNRESOLVED]: Only the table owns a ref;
    // logoff can remove TREE_NEW after this unlock.
    down_write(&sess->tree_conns_lock);
    ret = xa_err(xa_store(&sess->tree_conns,
                         tree_conn->id, tree_conn,
                         KSMBD_DEFAULT_GFP));
    up_write(&sess->tree_conns_lock);

    /* Insertion-error handling and accounting omitted. */
    // PRECOND [DELEGATED -> caller]: Check status.ret
    // before dereferencing status.tree_conn.
    return status;
}
